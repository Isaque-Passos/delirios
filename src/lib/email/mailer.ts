import nodemailer from "nodemailer";
import { EmailStatus } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { getEnv } from "@/lib/env";

export interface SendEmailInput {
  to: string;
  subject: string;
  text: string;
  html?: string;
  template: string;
  orderId?: string | null;
  userId?: string | null;
  payload?: Record<string, unknown>;
}

export interface EmailSendResult {
  emailLogId: string;
  status: EmailStatus;
  provider: string;
  errorMessage?: string;
}

export interface EmailTransportAdapter {
  readonly providerName: string;
  deliver(input: SendEmailInput): Promise<{ messageId: string }>;
}

/** Modo que só registra o e-mail, sem enviar. */
export const OUTBOX_PROVIDER = "outbox_homologation";

/** Limite de espera do provedor, para não travar o login nem o webhook do Pix. */
const SEND_TIMEOUT_MS = 10_000;

/** O remetente não recebe mensagens; respostas vão para o e-mail oficial das Configurações. */
async function getReplyTo(): Promise<string | undefined> {
  const settings = await prisma.siteSettings.findUnique({
    where: { id: "default" },
    select: { officialEmail: true },
  });
  return settings?.officialEmail || undefined;
}

class OutboxTransportAdapter implements EmailTransportAdapter {
  readonly providerName = OUTBOX_PROVIDER;

  async deliver(input: SendEmailInput): Promise<{ messageId: string }> {
    const messageId = `outbox-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (process.env.NODE_ENV !== "test") {
      console.info(`[EMAIL OUTBOX] para=${input.to} template=${input.template} assunto="${input.subject}"`);
    }
    return { messageId };
  }
}

class SmtpTransportAdapter implements EmailTransportAdapter {
  readonly providerName = "smtp";

  async deliver(input: SendEmailInput): Promise<{ messageId: string }> {
    const env = getEnv();
    const transporter = nodemailer.createTransport({
      host: env.smtpHost,
      port: env.smtpPort,
      secure: env.smtpSecure,
      auth: env.smtpUser ? { user: env.smtpUser, pass: env.smtpPass } : undefined,
      connectionTimeout: SEND_TIMEOUT_MS,
      greetingTimeout: SEND_TIMEOUT_MS,
      socketTimeout: SEND_TIMEOUT_MS,
    });

    const info = await transporter.sendMail({
      from: env.emailFrom,
      to: input.to,
      replyTo: await getReplyTo(),
      subject: input.subject,
      text: input.text,
      html: input.html,
    });
    return { messageId: info.messageId };
  }
}

class ResendTransportAdapter implements EmailTransportAdapter {
  readonly providerName = "resend";

  async deliver(input: SendEmailInput): Promise<{ messageId: string }> {
    const env = getEnv();
    if (!env.resendApiKey) {
      throw new Error("RESEND_API_KEY não configurada.");
    }
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.emailFrom,
        to: [input.to],
        reply_to: await getReplyTo(),
        subject: input.subject,
        text: input.text,
        html: input.html,
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });

    if (!response.ok) {
      const errBody = await response.text();
      throw new Error(`Resend HTTP ${response.status}: ${errBody.slice(0, 200)}`);
    }

    const data = (await response.json()) as { id?: string };
    return { messageId: data.id ?? "resend-ok" };
  }
}

let customTransportForTests: EmailTransportAdapter | null = null;

export function setEmailTransportForTests(adapter: EmailTransportAdapter | null) {
  customTransportForTests = adapter;
}

function resolveTransport(): EmailTransportAdapter {
  if (customTransportForTests) return customTransportForTests;
  const env = getEnv();

  // Nunca envia e-mails reais durante testes automatizados
  if (process.env.NODE_ENV === "test") {
    return new OutboxTransportAdapter();
  }

  if (env.emailMode === "smtp") return new SmtpTransportAdapter();
  if (env.emailMode === "resend") return new ResendTransportAdapter();
  return new OutboxTransportAdapter();
}

/**
 * Envia e-mail transacional gravando o resultado em EmailLog.
 * Nunca propaga exceção para não interromper a confirmação de uma compra já paga.
 */
export async function sendTransactionalEmail(input: SendEmailInput): Promise<EmailSendResult> {
  const transport = resolveTransport();

  const log = await prisma.emailLog.create({
    data: {
      orderId: input.orderId ?? null,
      userId: input.userId ?? null,
      toEmail: input.to,
      subject: input.subject,
      template: input.template,
      status: EmailStatus.PENDING,
      provider: transport.providerName,
      attempts: 1,
      payloadJson: input.payload ? (input.payload as object) : undefined,
    },
  });

  try {
    const { messageId } = await transport.deliver(input);
    await prisma.emailLog.update({
      where: { id: log.id },
      data: {
        status: EmailStatus.SENT,
        providerMessageId: messageId,
        sentAt: new Date(),
      },
    });
    return {
      emailLogId: log.id,
      status: EmailStatus.SENT,
      provider: transport.providerName,
    };
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : "Erro desconhecido ao enviar e-mail";
    console.error(`[EMAIL] Falha no envio (${transport.providerName}, ${input.template}, log ${log.id}): ${errorMessage}`);
    await prisma.emailLog.update({
      where: { id: log.id },
      data: {
        status: EmailStatus.FAILED,
        errorMessage: errorMessage.slice(0, 500),
      },
    });
    return {
      emailLogId: log.id,
      status: EmailStatus.FAILED,
      provider: transport.providerName,
      errorMessage,
    };
  }
}
