export type AppEnvironment = "development" | "homologation" | "production";
export type PaymentMode = "homologation" | "mercadopago";
/** De qual ambiente do Mercado Pago são as credenciais configuradas. */
export type MpCredentials = "test" | "production" | "";
export type EmailMode = "outbox" | "smtp" | "resend";

/** Segredos que aparecem no repositório e, portanto, são públicos. */
const PUBLIC_PLACEHOLDER_SECRETS = new Set([
  "troque-por-um-segredo-aleatorio-de-pelo-menos-32-caracteres",
  "dev-homologation-secret-atletica-delirio-local-32",
  "dev-local-secret-atletica-delirio-unsafe-for-prod",
  "dev-homologation-secret-atletica-delirio-unsafe-for-prod",
]);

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
  // Fora do desenvolvimento local (homologação e produção podem estar expostas na internet),
  // o segredo precisa existir, ter 32+ caracteres e não pode ser um valor público do repositório.
  // Antes, homologação sem AUTH_SECRET caía num segredo fixo do código, o que permitia forjar
  // a assinatura do webhook de pagamento (que usa este segredo como reserva em homologação).
  if (appEnv !== "development") {
    if (authSecret.length < 32) {
      throw new Error(
        `AUTH_SECRET inválido para ${appEnv} (mínimo 32 caracteres aleatórios). Gere com: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
      );
    }
    if (PUBLIC_PLACEHOLDER_SECRETS.has(authSecret)) {
      throw new Error(`AUTH_SECRET de exemplo não pode ser usado em ${appEnv}. Gere um segredo aleatório.`);
    }
  }

  const effectiveAuthSecret =
    authSecret.length >= 16
      ? authSecret
      : "dev-local-secret-atletica-delirio-unsafe-for-prod";

  const isProduction = appEnv === "production";
  const mpAccessToken = (process.env.MP_ACCESS_TOKEN ?? "").trim();
  const mpWebhookSecret = (process.env.MP_WEBHOOK_SECRET ?? "").trim();
  const mpReceivingAccountId = (process.env.MP_RECEIVING_ACCOUNT_ID ?? "").trim();
  // As credenciais de teste da API de Orders também começam com APP_USR, então o token sozinho não
  // diz de qual ambiente ele é: quem configura declara em MP_CREDENTIALS.
  const mpCredentials: MpCredentials =
    process.env.MP_CREDENTIALS === "test" || process.env.MP_CREDENTIALS === "production"
      ? process.env.MP_CREDENTIALS
      : "";
  const mpCredentialsMatchEnv =
    mpCredentials === (isProduction ? "production" : "test") &&
    !(isProduction && mpAccessToken.startsWith("TEST-"));

  return {
    appEnv,
    isProduction,
    appBaseUrl: (process.env.APP_BASE_URL ?? "http://localhost:3100").replace(/\/$/, ""),
    authSecret: effectiveAuthSecret,
    salesEnabledEnv: readBool(process.env.SALES_ENABLED, false),
    receivingAccountReady: readBool(process.env.RECEIVING_ACCOUNT_READY, false),
    paymentMode,
    mpAccessToken,
    mpWebhookSecret,
    mpReceivingAccountId,
    mpCredentials,
    mpCredentialsMatchEnv,
    // Sem a chave do webhook o cliente pagaria e o aviso seria recusado; com credenciais de teste em
    // produção, ingressos sairiam sem dinheiro de verdade; sem a conta configurada, não dá para
    // conferir quem recebeu. Em todos os casos o checkout fica fechado.
    mercadoPagoReady:
      paymentMode === "mercadopago" &&
      Boolean(mpAccessToken && mpWebhookSecret) &&
      mpCredentialsMatchEnv &&
      (!isProduction || Boolean(mpReceivingAccountId)),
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
    supabaseUrl: (process.env.SUPABASE_URL ?? "").replace(/\/$/, ""),
    supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY ?? "",
    supabaseStorageBucket: process.env.SUPABASE_STORAGE_BUCKET || "uploads",
  };
}
