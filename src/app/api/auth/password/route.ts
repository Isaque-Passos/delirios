import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import {
  hashPassword,
  requireSessionUser,
  verifyPassword,
} from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const passwordSchema = z.object({
  currentPassword: z.string().optional(),
  newPassword: z.string().min(8, "A nova senha deve ter pelo menos 8 caracteres.").max(120),
});

/**
 * Permite que o usuário JÁ autenticado (ex.: via link temporário por e-mail)
 * defina sua senha inicial ou altere uma senha existente.
 */
export async function POST(request: Request) {
  try {
    const sessionUser = await requireSessionUser();
    const body = await parseJsonBody(request, passwordSchema);

    const dbUser = await prisma.user.findUnique({ where: { id: sessionUser.id } });
    if (!dbUser || !dbUser.active) {
      return jsonError("Conta não encontrada.", 404);
    }

    if (dbUser.passwordHash) {
      if (!body.currentPassword) {
        return jsonError("Informe a senha atual para alterar a senha.", 400);
      }
      const matches = await verifyPassword(body.currentPassword, dbUser.passwordHash);
      if (!matches) {
        return jsonError("Senha atual incorreta.", 401);
      }
    }

    const nextHash = await hashPassword(body.newPassword);
    await prisma.user.update({
      where: { id: dbUser.id },
      data: { passwordHash: nextHash },
    });

    // Derruba as outras sessões abertas (outros aparelhos). Se alguém tinha entrado
    // na conta, perde o acesso assim que o dono troca a senha.
    await prisma.session.updateMany({
      where: { userId: dbUser.id, revokedAt: null, id: { not: sessionUser.sessionId } },
      data: { revokedAt: new Date() },
    });

    await recordAuditLog({
      actorUserId: dbUser.id,
      actorRole: dbUser.role,
      action: dbUser.passwordHash ? "AUTH_PASSWORD_CHANGED" : "AUTH_PASSWORD_DEFINED",
      entityType: "User",
      entityId: dbUser.id,
      summary: dbUser.passwordHash
        ? "Senha alterada após autenticação"
        : "Senha inicial definida após comprovação de identidade autenticada",
    });

    return jsonOk({ ok: true });
  } catch (err) {
    return handleRouteError(err);
  }
}
