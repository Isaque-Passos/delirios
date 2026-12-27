import { z } from "zod";
import {
  createMagicLoginToken,
  getRequestClientKey,
  normalizeEmail,
} from "@/lib/auth/session";
import { checkRateLimit, hashClientIdentifier } from "@/lib/audit/audit";
import { getEnv } from "@/lib/env";
import { sendTransactionalEmail } from "@/lib/email/mailer";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const magicSchema = z.object({
  email: z.string().trim().email("Informe um e-mail válido."),
});

export async function POST(request: Request) {
  try {
    const clientKey = await getRequestClientKey();
    const limit = await checkRateLimit(`auth:magic:${clientKey}`, 8, 60_000 * 10);
    if (!limit.allowed) {
      return jsonError("Muitas solicitações de link de acesso. Aguarde alguns minutos.", 429);
    }

    const body = await parseJsonBody(request, magicSchema);

    // Limite por destinatário: impede usar o site para encher a caixa de e-mail de alguém.
    // Responde a mesma mensagem de sucesso para não revelar nada sobre o e-mail.
    const emailLimit = await checkRateLimit(
      `auth:magic-email:${hashClientIdentifier(normalizeEmail(body.email))}`,
      3,
      60_000 * 15
    );
    if (!emailLimit.allowed) {
      return jsonOk({
        message:
          "Se o e-mail estiver correto, enviamos um link de acesso temporário válido por 15 minutos.",
      });
    }
    const { email, rawToken } = await createMagicLoginToken(body.email);
    const env = getEnv();
    const verifyUrl = `${env.appBaseUrl}/api/auth/magic-link/verify?token=${encodeURIComponent(rawToken)}`;

    await sendTransactionalEmail({
      to: email,
      subject: "Atlética Delírio — Seu link temporário de acesso",
      text: `Use o link abaixo (válido por 15 minutos e de uso único) para entrar na sua área do comprador:\n\n${verifyUrl}\n\nSe você não solicitou este acesso, ignore este e-mail.`,
      template: "magic_link",
    });

    // Nunca revela se o e-mail já possuía conta. A prévia do link só aparece no desenvolvimento local:
    // em homologação (que pode estar pública) ela permitia entrar na conta de qualquer e-mail, inclusive admin.
    return jsonOk({
      message:
        "Se o e-mail estiver correto, enviamos um link de acesso temporário válido por 15 minutos.",
      ...(env.appEnv === "development" && env.emailMode === "outbox"
        ? { homologPreviewUrl: verifyUrl }
        : {}),
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
