export type AppEnvironment = "development" | "homologation" | "production";
export type PaymentMode = "homologation" | "mercadopago";
export type EmailMode = "outbox" | "smtp" | "resend";

function readBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value.toLowerCase() === "true";
}

function readInt(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function getEnv() {
  const appEnvRaw = process.env.APP_ENV ?? (process.env.NODE_ENV === "production" ? "production" : "development");
  const appEnv: AppEnvironment =
    appEnvRaw === "production" || appEnvRaw === "homologation" ? appEnvRaw : "development";

  const paymentMode: PaymentMode =
    process.env.PAYMENT_MODE === "mercadopago" ? "mercadopago" : "homologation";

  const emailMode: EmailMode =
    process.env.EMAIL_MODE === "smtp" || process.env.EMAIL_MODE === "resend"
      ? process.env.EMAIL_MODE
      : "outbox";

  const authSecret = process.env.AUTH_SECRET ?? "";
  if (appEnv === "production" && authSecret.length < 32) {
    throw new Error("AUTH_SECRET inválido para produção (mínimo 32 caracteres).");
  }

  const effectiveAuthSecret =
    authSecret.length >= 16
      ? authSecret
      : "dev-homologation-secret-atletica-delirio-unsafe-for-prod";

  return {
    appEnv,
    isProduction: appEnv === "production",
    appBaseUrl: (process.env.APP_BASE_URL ?? "http://localhost:3100").replace(/\/$/, ""),
    authSecret: effectiveAuthSecret,
    salesEnabledEnv: readBool(process.env.SALES_ENABLED, false),
    receivingAccountReady: readBool(process.env.RECEIVING_ACCOUNT_READY, false),
    paymentMode,
    mpAccessToken: process.env.MP_ACCESS_TOKEN ?? "",
    mpWebhookSecret: process.env.MP_WEBHOOK_SECRET ?? "",
    mpReceivingAccountId: process.env.MP_RECEIVING_ACCOUNT_ID ?? "",
    reservationTtlMinutes: readInt(process.env.RESERVATION_TTL_MINUTES, 15),
    emailMode,
    emailFrom: process.env.EMAIL_FROM ?? "Atlética Delírio <nao-responda@exemplo.invalid>",
    smtpHost: process.env.SMTP_HOST ?? "127.0.0.1",
    smtpPort: readInt(process.env.SMTP_PORT, 1025),
    smtpSecure: readBool(process.env.SMTP_SECURE, false),
    smtpUser: process.env.SMTP_USER ?? "",
    smtpPass: process.env.SMTP_PASS ?? "",
    resendApiKey: process.env.RESEND_API_KEY ?? "",
    uploadDir: process.env.UPLOAD_DIR ?? "./uploads",
  };
}
