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

/** Grava a imagem com nome aleatório e devolve a URL pública servida por /api/uploads/[name]. */
export async function saveUploadedImage(buf: Buffer, type: AllowedImageType): Promise<string> {
  const name = `${crypto.randomBytes(16).toString("hex")}.${type.ext}`;
  const root = uploadRoot();
  await fs.mkdir(root, { recursive: true });
  await fs.writeFile(path.join(root, name), buf, { flag: "wx" });
  return `/api/uploads/${name}`;
}

/** Lê uma imagem enviada. Aceita só nomes gerados por saveUploadedImage (sem path traversal). */
export async function readUploadedImage(name: string): Promise<{ data: Buffer; mime: string } | null> {
  if (!STORED_NAME_PATTERN.test(name)) return null;
  try {
    const data = await fs.readFile(path.join(uploadRoot(), name));
    const ext = name.split(".").pop()!;
    return { data, mime: MIME_BY_EXT[ext] };
  } catch {
    return null;
  }
}
