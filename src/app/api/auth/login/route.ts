import { z } from "zod";
import { prisma } from "@/lib/db/prisma";
import {
  createSessionRecord,
  getRequestClientKey,
  normalizeEmail,
  setSessionCookie,
  verifyPassword,
} from "@/lib/auth/session";
import { checkRateLimit, recordAuditLog } from "@/lib/audit/audit";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const loginSchema = z.object({
  email: z.string().trim().email("Informe um e-mail válido."),
  password: z.string().min(1, "Informe sua senha."),
});

export async function POST(request: Request) {
  try {
    const clientKey = await getRequestClientKey();
    const limit = await checkRateLimit(`auth:login:${clientKey}`, 12, 60_000 * 5);
    if (!limit.allowed) {
      return jsonError("Muitas tentativas de login. Aguarde alguns minutos.", 429);
    }

    const body = await parseJsonBody(request, loginSchema);
    const email = normalizeEmail(body.email);

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.active || !user.passwordHash) {
      return jsonError("E-mail ou senha inválidos.", 401);
    }

    const ok = await verifyPassword(body.password, user.passwordHash);
    if (!ok) {
      await recordAuditLog({
        actorUserId: user.id,
        action: "AUTH_LOGIN_FAILED",
        entityType: "User",
        entityId: user.id,
        summary: "Tentativa de login com senha incorreta",
      });
      return jsonError("E-mail ou senha inválidos.", 401);
    }

    const { jwt, expiresAt } = await createSessionRecord({
      userId: user.id,
      role: user.role,
      userAgent: request.headers.get("user-agent"),
    });
    await setSessionCookie(jwt, expiresAt);

    await recordAuditLog({
      actorUserId: user.id,
      actorRole: user.role,
      action: "AUTH_LOGIN_SUCCESS",
      entityType: "User",
      entityId: user.id,
      summary: "Login realizado com senha",
    });

    return jsonOk({
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
