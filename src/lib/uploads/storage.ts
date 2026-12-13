import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getEnv } from "@/lib/env";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

export type AllowedImageType = { ext: "png" | "jpg" | "webp"; mime: string };

/**
 * Identifica a imagem pelos "magic bytes" do conteúdo, nunca pela extensão ou pelo
 * Content-Type enviados pelo navegador (que o usuário controla).
 */
export function detectImageType(buf: Buffer): AllowedImageType | null {
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 &&
    buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a
  ) {
    return { ext: "png", mime: "image/png" };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: "jpg", mime: "image/jpeg" };
  }
  if (
    buf.length >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    return { ext: "webp", mime: "image/webp" };
  }
  return null;
}

const STORED_NAME_PATTERN = /^[a-f0-9]{32}\.(png|jpg|webp)$/;

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
};

function uploadRoot(): string {
  return path.resolve(process.cwd(), getEnv().uploadDir);
}

type SupabaseStorageConfig = { url: string; key: string; bucket: string };

/**
 * Supabase Storage é usado quando SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY estão definidos.
 * Necessário em hospedagens serverless (Vercel), onde o disco é somente leitura/efêmero.
 * Sem essas variáveis, as imagens continuam no diretório local UPLOAD_DIR.
 */
function supabaseStorageConfig(): SupabaseStorageConfig | null {
  const env = getEnv();
  if (!env.supabaseUrl || !env.supabaseServiceRoleKey) return null;
  return { url: env.supabaseUrl, key: env.supabaseServiceRoleKey, bucket: env.supabaseStorageBucket };
}

function supabaseHeaders(cfg: SupabaseStorageConfig): Record<string, string> {
  // Chaves novas (sb_secret_...) vão só no cabeçalho apikey; a chave legada service_role é um JWT
  // e também precisa ir no Authorization.
  const headers: Record<string, string> = { apikey: cfg.key };
  if (cfg.key.startsWith("eyJ")) headers.Authorization = `Bearer ${cfg.key}`;
  return headers;
}

function supabaseObjectUrl(cfg: SupabaseStorageConfig, prefix: "" | "authenticated/", name: string): string {
  return `${cfg.url}/storage/v1/object/${prefix}${encodeURIComponent(cfg.bucket)}/${name}`;
}

/** Grava a imagem com nome aleatório e devolve a URL pública servida por /api/uploads/[name]. */
export async function saveUploadedImage(buf: Buffer, type: AllowedImageType): Promise<string> {
  const name = `${crypto.randomBytes(16).toString("hex")}.${type.ext}`;
  const cfg = supabaseStorageConfig();
  if (cfg) {
    const response = await fetch(supabaseObjectUrl(cfg, "", name), {
      method: "POST",
      headers: { ...supabaseHeaders(cfg), "Content-Type": type.mime, "x-upsert": "false" },
      body: new Uint8Array(buf),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`Falha ao enviar imagem ao Supabase Storage (HTTP ${response.status}): ${detail.slice(0, 200)}`);
    }
    return `/api/uploads/${name}`;
  }
  const root = uploadRoot();
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, name), buf, { flag: "wx" });
  return `/api/uploads/${name}`;
}

/** Lê uma imagem enviada. Aceita só nomes gerados por saveUploadedImage (sem path traversal). */
export async function readUploadedImage(name: string): Promise<{ data: Buffer; mime: string } | null> {
  if (!STORED_NAME_PATTERN.test(name)) return null;
  const ext = name.split(".").pop()!;
  const cfg = supabaseStorageConfig();
  if (cfg) {
    const response = await fetch(supabaseObjectUrl(cfg, "authenticated/", name), {
      headers: supabaseHeaders(cfg),
      cache: "no-store",
    });
    if (response.status === 400 || response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Falha ao ler imagem do Supabase Storage (HTTP ${response.status}).`);
    }
    return { data: Buffer.from(await response.arrayBuffer()), mime: MIME_BY_EXT[ext] };
  }
  try {
    const data = await fs.readFile(path.join(uploadRoot(), name));
    return { data, mime: MIME_BY_EXT[ext] };
  } catch {
    return null;
  }
}
