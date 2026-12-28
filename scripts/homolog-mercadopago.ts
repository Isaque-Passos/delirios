/**
 * Homologação contra a API real do Mercado Pago, com credenciais de TESTE.
 * 1. API: cria, repete, consulta, busca, cancela, aprova e reembolsa orders.
 * 2. Site: com DATABASE_URL, repete aprovação, reembolso e expiração pelas regras do site, conferindo
 *    ingresso e estoque. Grava no banco, então só pode ser o de homologação.
 * 3. Webhook: na Vercel, envia ao deploy que está no ar avisos assinados por este script. Prova que o
 *    endereço público, a assinatura e o tratamento funcionam; a entrega pelo Mercado Pago depende do painel.
 * Uso: npx tsx --env-file=.env.homologacao scripts/homolog-mercadopago.ts
 */
import crypto from "node:crypto";
import { EventStatus, OrderStatus, PaymentAttemptStatus, RefundStatus, UserRole } from "@prisma/client";
import { createCancellationRequest, decideCancellationAndRefund, syncProcessingRefunds } from "@/lib/cancellations/service";
import { prisma } from "@/lib/db/prisma";
import { getEnv } from "@/lib/env";
import { createTicketOrder } from "@/lib/orders/service";
import { buildMercadoPagoSignatureHeader, resolvePixPaymentGateway } from "@/lib/payments/provider";
import { refreshPendingPixPayment, releaseExpiredReservations } from "@/lib/payments/service";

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

/** Mostra só status, códigos de erro e contagem: a resposta traz dados de outras orders. */
async function describeSearch(reference: string) {
  const day = 86_400_000;
  const dates = {
    begin_date: new Date(Date.now() - 2 * day).toISOString(),
    end_date: new Date(Date.now() + day).toISOString(),
  };
  for (const path of ["/v1/orders", "/v1/orders/search"]) {
    for (const params of [{ external_reference: reference, ...dates }, { external_reference: reference }, dates]) {
      const response = await fetch(`https://api.mercadopago.com${path}?${new URLSearchParams(params)}`, {
        headers: { Authorization: `Bearer ${process.env.MP_ACCESS_TOKEN}` },
        signal: AbortSignal.timeout(10_000),
      });
      const body = await response.json().catch(() => ({}));
      const list = Array.isArray(body.data) ? body.data : null;
      const codes = Array.isArray(body.errors) ? body.errors.map((e: { code?: string }) => e.code) : [];
      const hit = list?.some((order: { external_reference?: string }) => order.external_reference === reference);
      console.log(
        `  ${path} [${Object.keys(params)}]: HTTP ${response.status}, campos ${Object.keys(body)}, ` +
          `${list?.length ?? "-"} orders, achou=${Boolean(hit)} ${codes}`
      );
    }
  }
}

async function testApi() {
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

  const search = async () => gateway.findPaymentByExternalReference!(pendingInput.orderId);
  const found = await waitFor(search, Boolean);
  if (found?.providerOrderId === pending.providerOrderId) {
    console.log("ok  busca pela referência encontra a order");
  } else {
    console.log("aviso: a busca pela referência não encontrou a order");
    await describeSearch(pendingInput.orderId);
  }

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
}

async function createTestEvent() {
  const suffix = crypto.randomUUID().slice(0, 8);
  const event = await prisma.event.create({
    data: {
      slug: `homolog-${suffix}`,
      title: `Homologação automática ${suffix}`,
      description: "Criado por scripts/homolog-mercadopago.ts",
      startsAt: new Date(Date.now() + 7 * 86_400_000),
      venueName: "Teste",
      venueAddress: "Teste",
      totalCapacity: 10,
      status: EventStatus.PUBLISHED,
      salesOpen: true,
      ticketLots: { create: { name: "Teste", priceCents: 1000, quantityTotal: 10, maxPerOrder: 5, active: true } },
    },
    include: { ticketLots: true },
  });
  return { event, lotId: event.ticketLots[0].id };
}

const buyTicket = (eventId: string, ticketLotId: string, buyerName: string) =>
  createTicketOrder({
    buyerName,
    buyerEmail: "test_payer@example.com",
    eventId,
    items: [{ ticketLotId, quantity: 1 }],
  });

async function testSite() {
  const { event, lotId } = await createTestEvent();
  const admin = await prisma.user.create({
    data: { name: "Homologação automática", email: `${event.slug}@delirio.invalid`, role: UserRole.ADMIN, active: false },
  });
  const buy = (buyerName: string) => buyTicket(event.id, lotId, buyerName);
  const readOrder = (id: string) =>
    prisma.order.findUniqueOrThrow({ where: { id }, include: { tickets: true, emailLogs: true } });
  const readLot = () => prisma.ticketLot.findUniqueOrThrow({ where: { id: lotId } });

  try {
    const { order } = await buy("APRO Teste");
    const paid = await waitFor(
      async () => {
        await refreshPendingPixPayment(order.id);
        return readOrder(order.id);
      },
      (o) => o.status === OrderStatus.PAID
    );
    check(paid.status === OrderStatus.PAID, "site: pedido pago após consultar o Mercado Pago");
    check(paid.tickets.length === 1 && paid.emailLogs.length === 1, "site: um ingresso e um e-mail registrado");
    check((await readLot()).quantitySold === 1, "site: uma vaga vendida");

    const request = await createCancellationRequest({
      orderId: order.id,
      userId: order.userId,
      reason: "Teste de homologação",
    });
    const { refund } = await decideCancellationAndRefund({
      cancellationRequestId: request.id,
      adminUserId: admin.id,
      adminRole: UserRole.ADMIN,
      decision: "APPROVE_WITH_REFUND",
      adminDecisionNote: "Teste de homologação",
    });
    const refundDone = await waitFor(
      async () => {
        await syncProcessingRefunds({ orderId: order.id });
        return prisma.refund.findUniqueOrThrow({ where: { id: refund!.id } });
      },
      (r) => r.status !== RefundStatus.PROCESSING
    );
    check(refundDone.status === RefundStatus.APPROVED, "site: reembolso confirmado");
    check((await readOrder(order.id)).status === OrderStatus.REFUNDED, "site: pedido reembolsado");
    check((await readLot()).quantitySold === 0, "site: vaga devolvida");

    const { order: unpaid, paymentAttempt } = await buy("Comprador Teste");
    await prisma.order.update({ where: { id: unpaid.id }, data: { reservationExpiresAt: new Date(Date.now() - 1000) } });
    await releaseExpiredReservations();
    check((await readOrder(unpaid.id)).status === OrderStatus.EXPIRED, "site: reserva vencida expira o pedido");
    check((await readLot()).quantityReserved === 0, "site: reserva liberada");
    const canceled = await waitFor(
      () => resolvePixPaymentGateway().fetchPayment(paymentAttempt),
      (p) => p.status === PaymentAttemptStatus.CANCELLED
    );
    check(canceled.status === PaymentAttemptStatus.CANCELLED, "site: order cancelada no Mercado Pago");
  } finally {
    await prisma.event.update({ where: { id: event.id }, data: { status: EventStatus.DRAFT, salesOpen: false } });
  }
}

/** Avisos que não vieram deste script, ou seja, enviados pelo Mercado Pago. */
async function reportReceivedWebhooks() {
  const events = await prisma.webhookEvent.groupBy({
    by: ["status", "signatureValid"],
    where: { NOT: { requestId: { startsWith: "homolog-" } } },
    _count: true,
  });
  console.log(
    events.length
      ? `avisos recebidos do Mercado Pago: ${events.map((e) => `${e._count} ${e.status} (assinatura ${e.signatureValid ? "válida" : "inválida"})`).join(", ")}`
      : "aviso: nenhum aviso enviado pelo Mercado Pago chegou até agora"
  );
}

async function testWebhook() {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const secret = process.env.MP_WEBHOOK_SECRET;
  console.log(`webhook: segredo de acesso ${bypass ? "existe" : "NÃO existe"}, assinatura ${secret ? "existe" : "NÃO existe"}`);
  if (!secret) return;

  const send = async (orderId: string, eventId: string, signingSecret: string) => {
    const requestId = `homolog-${crypto.randomUUID()}`;
    const query = new URLSearchParams({ "data.id": orderId, type: "order" });
    if (bypass) query.set("x-vercel-protection-bypass", bypass);
    const response = await fetch(`${getEnv().appBaseUrl}/api/payments/webhook/mercadopago?${query}`, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        "x-request-id": requestId,
        "x-signature": buildMercadoPagoSignatureHeader({
          dataId: orderId,
          requestId,
          ts: String(Date.now()),
          secret: signingSecret,
        }),
      },
      body: JSON.stringify({ id: eventId, type: "order", action: "order.processed", data: { id: orderId } }),
      signal: AbortSignal.timeout(20_000),
    });
    const fromSite = (response.headers.get("content-type") ?? "").includes("application/json");
    return { status: response.status, fromSite };
  };

  const { event, lotId } = await createTestEvent();
  try {
    const { order, paymentAttempt } = await buyTicket(event.id, lotId, "APRO Teste");
    const providerOrderId = paymentAttempt.providerOrderId!;
    await waitFor(
      () => resolvePixPaymentGateway().fetchPayment(paymentAttempt),
      (p) => p.status === PaymentAttemptStatus.APPROVED
    );

    const forged = await send(providerOrderId, `${order.id}-falso`, "assinatura-errada");
    check(forged.fromSite, `webhook: endereço público responde pelo site, não pelo login da Vercel (HTTP ${forged.status})`);
    check(forged.status === 401, "webhook: assinatura errada é recusada");

    const eventId = `${order.id}-aviso`;
    const accepted = await send(providerOrderId, eventId, secret);
    check(accepted.status === 200, `webhook: aviso assinado é aceito (HTTP ${accepted.status})`);
    const readTickets = () => prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { tickets: true } });
    const paid = await readTickets();
    check(paid.status === OrderStatus.PAID && paid.tickets.length === 1, "webhook: pedido pago com um ingresso");

    const repeated = await send(providerOrderId, eventId, secret);
    check(repeated.status === 200 && (await readTickets()).tickets.length === 1, "webhook: aviso repetido não duplica");
  } finally {
    await prisma.event.update({ where: { id: event.id }, data: { status: EventStatus.DRAFT, salesOpen: false } });
  }
}

async function main() {
  const env = getEnv();
  if (env.isProduction || env.paymentMode !== "mercadopago" || env.mpCredentials !== "test") {
    throw new Error("Exige APP_ENV=homologation, PAYMENT_MODE=mercadopago e MP_CREDENTIALS=test.");
  }
  await testApi();
  if (process.env.DATABASE_URL) {
    await testSite();
    await reportReceivedWebhooks();
    // Só na Vercel existe um endereço público usando este mesmo banco
    if (process.env.VERCEL) await testWebhook();
  }
  console.log("\nHomologação concluída.");
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
