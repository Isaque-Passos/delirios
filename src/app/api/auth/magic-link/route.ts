import { z } from "zod";
import {
  createMagicLoginToken,
  getRequestClientKey,
  normalizeEmail,
} from "@/lib/auth/session";
import { checkRateLimit, hashClientIdentifier } from "@/lib/audit/audit";
import { getEnv } from "@/lib/env";
import { OUTBOX_PROVIDER, sendTransactionalEmail } from "@/lib/email/mailer";
import { renderEmail } from "@/lib/email/templates";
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
    const verifyUrl = `${env.appBaseUrl}/entrar/confirmar?token=${encodeURIComponent(rawToken)}`;

    const sent = await sendTransactionalEmail({
      to: email,
      subject: "Atlética Delírio — Seu link temporário de acesso",
      ...renderEmail({
        heading: "Seu link de acesso",
        paragraphs: ["Use o link abaixo para entrar na sua área do comprador. Ele vale por 15 minutos e só funciona uma vez."],
        action: { label: "Entrar na minha conta", url: verifyUrl },
        footnote: "Se você não pediu este acesso, ignore este e-mail.",
      }),
      template: "magic_link",
    });

    // Vale para qualquer endereço, com ou sem conta, então não revela quem é cadastrado.
    const notDelivered = sent.provider === OUTBOX_PROVIDER && env.appEnv !== "development";
    if (sent.status === "FAILED" || notDelivered) {
      return jsonError(
        "Não conseguimos enviar o e-mail agora. Tente de novo em alguns minutos ou entre com sua senha.",
        503
      );
    }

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
