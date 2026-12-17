import { z } from "zod";
import { UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import {
  createSessionRecord,
  getRequestClientKey,
  hashPassword,
  normalizeEmail,
  setSessionCookie,
} from "@/lib/auth/session";
import { checkRateLimit, recordAuditLog } from "@/lib/audit/audit";
import { PRIVACY_POLICY_VERSION } from "@/lib/privacy/policy";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const registerSchema = z.object({
  name: z.string().trim().min(2, "Informe seu nome completo.").max(120),
  email: z.string().trim().email("Informe um e-mail válido.").max(160),
  phone: z.string().trim().max(30).optional().nullable(),
  password: z
    .string()
    .min(8, "A senha deve ter pelo menos 8 caracteres.")
    .max(120),
  acceptPrivacy: z.literal(true, {
    error: "Para criar a conta, confirme que leu a Política de Privacidade.",
  }),
});

export async function POST(request: Request) {
  try {
    const clientKey = await getRequestClientKey(request);
    const limit = await checkRateLimit(`auth:register:${clientKey}`, 10, 60_000 * 10);
    if (!limit.allowed) {
      return jsonError("Muitas tentativas de cadastro. Aguarde alguns minutos.", 429);
    }

    const body = await parseJsonBody(request, registerSchema);
    const email = normalizeEmail(body.email);

    // Nunca permite atribuir ou sobrescrever senha em conta existente sem comprovação prévia de posse do e-mail
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      await recordAuditLog({
        actorUserId: existing.id,
        action: "AUTH_REGISTER_EXISTING_BLOCKED",
        entityType: "User",
        entityId: existing.id,
        summary: "Tentativa de atribuir senha via cadastro a e-mail já existente bloqueada",
      });
      return jsonError(
        "Já existe um cadastro associado a este e-mail. Entre com sua senha ou use o link temporário enviado ao seu e-mail para comprovar acesso.",
        409
      );
    }

    const passwordHash = await hashPassword(body.password);
    const user = await prisma.user.create({
      data: {
        name: body.name,
        email,
        phone: body.phone || null,
        passwordHash,
        role: UserRole.BUYER,
        privacyAcceptedAt: new Date(),
        privacyPolicyVersion: PRIVACY_POLICY_VERSION,
      },
    });

    const { jwt, expiresAt } = await createSessionRecord({
      userId: user.id,
      role: user.role,
      userAgent: request.headers.get("user-agent"),
    });
    await setSessionCookie(jwt, expiresAt);

    await recordAuditLog({
      actorUserId: user.id,
      actorRole: user.role,
      action: "AUTH_REGISTER",
      entityType: "User",
      entityId: user.id,
      summary: "Cadastro de novo comprador realizado",
    });

    return jsonOk(
      {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
        },
      },
      201
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
