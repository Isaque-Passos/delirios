import { PaymentProvider } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { getEnv } from "@/lib/env";
import { getSiteSettings } from "@/lib/settings/settings";

export interface PaymentSetupCheck {
  label: string;
  ok: boolean;
  hint: string;
}

export interface PaymentSetupStatus {
  webhookUrl: string;
  accountId: string | null;
  accountName: string | null;
  lastValidWebhookAt: Date | null;
  lastRejectedWebhookAt: Date | null;
  checks: PaymentSetupCheck[];
}

async function fetchMercadoPagoAccount(accessToken: string) {
  try {
    const response = await fetch("https://api.mercadopago.com/users/me", {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(8000),
      cache: "no-store",
    });
    if (!response.ok) {
      return {
        account: null,
        error:
          response.status === 401 || response.status === 403
            ? "O Mercado Pago recusou o token. Copie de novo o Access Token."
            : `O Mercado Pago respondeu com erro ${response.status}. Tente de novo em instantes.`,
      };
    }
    const data = (await response.json()) as { id?: number | string; nickname?: string; tags?: string[] };
    return {
      account: data.id ? { id: String(data.id), name: data.nickname ?? null, isTestUser: data.tags?.includes("test_user") ?? false } : null,
      error: data.id ? null : "O Mercado Pago não informou a conta deste token.",
    };
  } catch {
    return { account: null, error: "Não foi possível falar com o Mercado Pago agora." };
  }
}

/** Situação da configuração do Pix para o painel. Nunca devolve o token nem a chave do webhook. */
export async function getPaymentSetupStatus(): Promise<PaymentSetupStatus> {
  const env = getEnv();
  const [settings, lastValid, lastRejected, lookup] = await Promise.all([
    getSiteSettings(),
    prisma.webhookEvent.findFirst({
      where: { provider: PaymentProvider.MERCADO_PAGO, signatureValid: true, action: { startsWith: "order" } },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
    prisma.webhookEvent.findFirst({
      where: { provider: PaymentProvider.MERCADO_PAGO, signatureValid: false },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    }),
    env.mpAccessToken ? fetchMercadoPagoAccount(env.mpAccessToken) : null,
  ]);

  const account = lookup?.account ?? null;
  const expected = env.isProduction ? "production" : "test";
  const testAccountInProduction = env.isProduction && Boolean(account?.isTestUser);

  return {
    webhookUrl: `${env.appBaseUrl}/api/payments/webhook/mercadopago`,
    accountId: account?.id ?? null,
    accountName: account?.name ?? null,
    lastValidWebhookAt: lastValid?.createdAt ?? null,
    lastRejectedWebhookAt: lastRejected?.createdAt ?? null,
    checks: [
      {
        label: "Access Token aceito pelo Mercado Pago",
        ok: Boolean(account),
        hint: lookup?.error ?? "Defina MP_ACCESS_TOKEN na Vercel.",
      },
      {
        label: env.isProduction ? "Credenciais de produção" : "Credenciais de teste",
        ok: env.mpCredentialsMatchEnv && !testAccountInProduction,
        hint: testAccountInProduction
          ? "O token é de uma conta de teste. Use o de produção em MP_ACCESS_TOKEN."
          : `Use as credenciais de ${env.isProduction ? "produção" : "teste"} e defina MP_CREDENTIALS como ${expected}.`,
      },
      {
        label: "Conta recebedora conferida",
        ok: Boolean(account && env.mpReceivingAccountId === account.id),
        hint: account
          ? `Defina MP_RECEIVING_ACCOUNT_ID como ${account.id} na Vercel.`
          : "Depende do Access Token.",
      },
      {
        label: "Chave do webhook definida",
        ok: Boolean(env.mpWebhookSecret),
        hint: "Defina MP_WEBHOOK_SECRET na Vercel.",
      },
      {
        label: "Aviso de pagamento já recebido",
        ok: Boolean(lastValid),
        hint: lastRejected
          ? "Chegou um aviso com assinatura inválida. Confira MP_WEBHOOK_SECRET."
          : "Em Webhooks, no Mercado Pago, marque o evento Order (Mercado Pago) e use o botão Simular.",
      },
      {
        label: "Pix real ligado",
        ok: env.paymentMode === "mercadopago",
        hint: "Defina PAYMENT_MODE como mercadopago na Vercel.",
      },
      {
        label: "Vendas liberadas na Vercel",
        ok: env.salesEnabledEnv && env.receivingAccountReady,
        hint: "Na hora de abrir: SALES_ENABLED e RECEIVING_ACCOUNT_READY como true.",
      },
      {
        label: "Vendas liberadas no painel",
        ok: settings.salesEnabled,
        hint: "Na hora de abrir: marque a opção de vendas abaixo e salve.",
      },
    ],
  };
}
