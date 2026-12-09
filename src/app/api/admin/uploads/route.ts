import { UserRole } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import { detectImageType, MAX_UPLOAD_BYTES, saveUploadedImage } from "@/lib/uploads/storage";
import { handleRouteError, jsonError, jsonOk } from "@/lib/http/api-utils";

/** Upload de imagem pelo painel (produtos e eventos). Valida o conteúdo real do arquivo. */
export async function POST(request: Request) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);

    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    if (!file || typeof file === "string") {
      return jsonError("Envie um arquivo de imagem no campo \"file\".", 400);
    }
    if (file.size === 0 || file.size > MAX_UPLOAD_BYTES) {
      return jsonError("A imagem deve ter até 5 MB.", 400);
    }

    const buf = Buffer.from(await file.arrayBuffer());
    const type = detectImageType(buf);
    if (!type) {
      return jsonError("Arquivo inválido: envie uma imagem PNG, JPEG ou WEBP.", 400);
    }

    const url = await saveUploadedImage(buf, type);

    await recordAuditLog({
      actorUserId: admin.id,
      actorRole: admin.role,
      action: "UPLOAD_IMAGE",
      entityType: "Upload",
      entityId: url,
      summary: `Imagem ${type.ext.toUpperCase()} enviada pelo painel (${buf.length} bytes)`,
    });

    return jsonOk({ url }, 201);
  } catch (err) {
    return handleRouteError(err);
  }
}
