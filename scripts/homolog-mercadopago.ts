/**
 * Homologação contra a API real do Mercado Pago, com credenciais de TESTE. Não usa banco nem site.
 * Uso: npx tsx --env-file=.env.homologacao scripts/homolog-mercadopago.ts
 */
import crypto from "node:crypto";
import { PaymentAttemptStatus } from "@prisma/client";
import { getEnv } from "@/lib/env";
import { resolvePixPaymentGateway } from "@/lib/payments/provider";

const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 60_000;

function check(condition: boolean, label: string) {
  if (!condition) throw new Error(`FALHOU: ${label}`);
  console.log(`ok  ${label}`);
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
    value = await read();
  }
  return value;
}

async function main() {
  const env = getEnv();
  if (env.isProduction || env.paymentMode !== "mercadopago" || env.mpCredentials !== "test") {
    throw new Error("Exige APP_ENV=homologation, PAYMENT_MODE=mercadopago e MP_CREDENTIALS=test.");
  }
  const gateway = resolvePixPaymentGateway();
  const run = `homolog-${crypto.randomUUID()}`;

  const inputFor = (name: string, payerName: string) => ({
    orderId: `${run}-${name}`,
    orderCode: name,
    amountCents: 1000,
    description: `Homologação Delírio ${name}`,
    payerName,
    payerEmail: "test_payer@example.com",
    expiresAt: new Date(Date.now() + 15 * 60_000),
    validForMinutes: 15,
    idempotencyKey: `${run}-${name}`,
  });

  const pendingInput = inputFor("cancelar", "Comprador Teste");
  const pending = await gateway.createPixPayment(pendingInput);
  check(Boolean(pending.pixQrCode), `criação com copia e cola (${pending.providerOrderId})`);

  const repeated = await gateway.createPixPayment(pendingInput);
  check(repeated.providerOrderId === pending.providerOrderId, "mesma chave devolve a mesma order");

  const fetched = await gateway.fetchPayment(pending);
  check(fetched.status === PaymentAttemptStatus.PENDING, "consulta mostra pendente");
  check(fetched.amountCents === 1000 && fetched.transactionAmountCents === 1000, "valores conferem");
  check(fetched.externalReference === pendingInput.orderId, "referência confere");
  check(Boolean(fetched.receivingAccountId), `conta recebedora: MP_RECEIVING_ACCOUNT_ID=${fetched.receivingAccountId}`);

  const found = await gateway.findPaymentByExternalReference!(pendingInput.orderId);
  console.log(
    found?.providerOrderId === pending.providerOrderId
      ? "ok  busca pela referência encontra a order"
      : "aviso: a busca pela referência não encontrou a order (pode haver atraso de indexação)"
  );

  await gateway.cancelPayment!(pending);
  const canceled = await waitFor(
    () => gateway.fetchPayment(pending),
    (p) => p.status === PaymentAttemptStatus.CANCELLED
  );
  check(canceled.status === PaymentAttemptStatus.CANCELLED, `cancelamento (${canceled.rawStatusDetail})`);

  // O primeiro nome APRO faz o ambiente de teste aprovar o Pix sozinho
  const toApprove = await gateway.createPixPayment(inputFor("aprovar", "APRO Teste"));
  const approved = await waitFor(
    () => gateway.fetchPayment(toApprove),
    (p) => p.status === PaymentAttemptStatus.APPROVED
  );
  check(approved.status === PaymentAttemptStatus.APPROVED, `aprovação (${approved.rawStatusDetail})`);
  check(approved.paidAmountCents === 1000, "valor pago confere");

  const refund = await gateway.createRefund({
    ...toApprove,
    amountCents: 1000,
    idempotencyKey: `${run}-reembolso`,
  });
  const refunded = await waitFor(
    () => gateway.fetchRefund!({ ...toApprove, providerRefundId: refund.providerRefundId }),
    (r) => r.status !== "PROCESSING"
  );
  check(refunded.status === "APPROVED", "reembolso total");

  console.log("\nAPI de Orders homologada. Falta testar o webhook pelo site de homologação.");
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
