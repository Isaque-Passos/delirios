import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventStatus, OrderStatus, PaymentAttemptStatus, ReservationStatus, WebhookStatus } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { createTicketOrder } from "@/lib/orders/service";
import {
  processMercadoPagoWebhook,
  refreshPendingPixPayment,
  releaseExpiredReservations,
} from "@/lib/payments/service";
import { buildMercadoPagoSignatureHeader } from "@/lib/payments/provider";
import { getPaymentSetupStatus } from "@/lib/payments/status";
import { getOperationalGuards, getSiteSettings } from "@/lib/settings/settings";

const THIRTY_MIN = 30 * 60_000;

interface FakePayment {
  id: number;
  status: string;
  external_reference: string;
  transaction_amount: number;
  date_of_expiration: string;
}

/** Mercado Pago de mentira: responde à API HTTP com as mesmas regras que o site precisa respeitar. */
describe("Pix pelo Mercado Pago (API simulada, PostgreSQL real)", () => {
  const payments = new Map<string, FakePayment>();
  const createBodies: Array<Record<string, unknown>> = [];
  let failNextCreate = false;
  let paymentReads = 0;
  let nextId = Date.now();

  async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const json = (data: unknown, status = 200) => Response.json(data, { status });
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

    if (url.pathname === "/users/me") return json({ id: 998877, nickname: "ATLETICA" });
    if (url.pathname === "/v1/payments/search") return json({ results: [] });
    if (url.pathname === "/v1/payments" && method === "POST") {
      createBodies.push(body);
      if (failNextCreate) {
        failNextCreate = false;
        return json({ message: "internal" }, 500);
      }
      const expiresIn = new Date(String(body.date_of_expiration)).getTime() - Date.now();
      if (expiresIn < THIRTY_MIN) return json({ message: "Invalid date_of_expiration" }, 400);
      const payment: FakePayment = {
        id: (nextId += 1),
        status: "pending",
        external_reference: String(body.external_reference),
        transaction_amount: Number(body.transaction_amount),
        date_of_expiration: String(body.date_of_expiration),
      };
      payments.set(String(payment.id), payment);
      return json(
        { ...payment, point_of_interaction: { transaction_data: { qr_code: "000201PIX", qr_code_base64: "AAAA" } } },
        201
      );
    }
    const payment = payments.get(url.pathname.split("/").pop() ?? "");
    if (!payment) return json({ message: "Payment not found" }, 404);
    if (method === "PUT") {
      if (payment.status !== "pending") return json({ message: "invalid state" }, 400);
      payment.status = String(body.status);
    } else {
      paymentReads += 1;
    }
    return json({ ...payment, currency_id: "BRL", collector_id: 998877 });
  }

  beforeEach(async () => {
    vi.stubEnv("PAYMENT_MODE", "mercadopago");
    vi.stubEnv("MP_ACCESS_TOKEN", "APP_USR-fake");
    vi.stubEnv("MP_RECEIVING_ACCOUNT_ID", "998877");
    vi.stubEnv("APP_BASE_URL", "https://site.exemplo");
    vi.stubGlobal("fetch", vi.fn(fakeFetch));
    payments.clear();
    createBodies.length = 0;
    failNextCreate = false;
    paymentReads = 0;
    await prisma.rateLimitRecord.deleteMany();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function buyTicket() {
    const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const event = await prisma.event.create({
      data: {
        slug: `mp-${suffix}`,
        title: "Festa Pix",
        description: "Teste",
        startsAt: new Date(Date.now() + 7 * 86_400_000),
        venueName: "Local",
        venueAddress: "Rua A",
        totalCapacity: 10,
        status: EventStatus.PUBLISHED,
        salesOpen: true,
        ticketLots: {
          create: { name: "Lote 1", priceCents: 4000, quantityTotal: 10, maxPerOrder: 5, active: true },
        },
      },
      include: { ticketLots: true },
    });
    const lotId = event.ticketLots[0].id;
    const result = await createTicketOrder({
      buyerName: "Compradora Pix",
      buyerEmail: `pix-${suffix}@teste.local`,
      eventId: event.id,
      items: [{ ticketLotId: lotId, quantity: 1 }],
    });
    return { ...result, lotId, paymentId: result.paymentAttempt.providerPaymentId! };
  }

  function webhook(dataId: string, type = "payment") {
    const requestId = `req-${Math.random()}`;
    return processMercadoPagoWebhook({
      xSignature: buildMercadoPagoSignatureHeader({
        dataId,
        requestId,
        ts: String(Date.now()),
        secret: process.env.MP_WEBHOOK_SECRET!,
      }),
      xRequestId: requestId,
      queryDataId: dataId,
      payload: { id: `evt-${Math.random()}`, type, action: "payment.updated", data: { id: dataId } },
    });
  }

  const expireReservation = (orderId: string) =>
    prisma.order.update({
      where: { id: orderId },
      data: { reservationExpiresAt: new Date(Date.now() - 1000) },
    });

  it("cria a cobrança com vencimento aceito pelo Mercado Pago e mostra ao comprador o prazo da reserva", async () => {
    const { order, paymentAttempt } = await buyTicket();
    expect(paymentAttempt.status).toBe(PaymentAttemptStatus.PENDING);
    expect(paymentAttempt.expiresAt).toEqual(order.reservationExpiresAt);
    expect(createBodies[0].notification_url).toBe(
      "https://site.exemplo/api/payments/webhook/mercadopago?source_news=webhooks"
    );
  });

  it("webhook assinado confirma o pedido e emite o ingresso uma única vez", async () => {
    const { order, paymentId } = await buyTicket();
    payments.get(paymentId)!.status = "approved";
    await webhook(paymentId);
    await webhook(paymentId);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(OrderStatus.PAID);
    expect(await prisma.ticket.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("confirma pela página do pedido se o webhook não chegar, sem consultar a cada atualização", async () => {
    const { order, paymentAttempt, paymentId } = await buyTicket();
    payments.get(paymentId)!.status = "approved";

    expect(await refreshPendingPixPayment(order.id)).toBe(false);
    expect(paymentReads).toBe(0);

    await prisma.paymentAttempt.update({
      where: { id: paymentAttempt.id },
      data: { lastCheckedAt: new Date(Date.now() - 60_000) },
    });
    const results = await Promise.all([refreshPendingPixPayment(order.id), refreshPendingPixPayment(order.id)]);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(paymentReads).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(OrderStatus.PAID);
  });

  it("cancela a cobrança no Mercado Pago quando a reserva vence", async () => {
    const { order, paymentId } = await buyTicket();
    await expireReservation(order.id);
    await releaseExpiredReservations();
    expect(payments.get(paymentId)!.status).toBe("cancelled");
  });

  it("pagamento após o prazo, antes da limpeza, devolve a vaga reservada e vai para reconciliação", async () => {
    const { order, paymentId, lotId } = await buyTicket();
    await expireReservation(order.id);
    payments.get(paymentId)!.status = "approved";
    await webhook(paymentId);

    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      OrderStatus.NEEDS_RECONCILIATION
    );
    const lot = await prisma.ticketLot.findUniqueOrThrow({ where: { id: lotId } });
    expect(lot.quantityReserved).toBe(0);
    expect(lot.quantitySold).toBe(0);
    expect(
      await prisma.inventoryReservation.count({ where: { orderId: order.id, status: ReservationStatus.ACTIVE } })
    ).toBe(0);
  });

  it("nova tentativa após falha do provedor envia o mesmo corpo com a mesma chave", async () => {
    failNextCreate = true;
    const err = await buyTicket().catch((e: unknown) => e);
    expect((err as Error).message).not.toMatch(/Mercado Pago|500/);
    const { createOrReusePixPaymentForOrder } = await import("@/lib/payments/service");
    await createOrReusePixPaymentForOrder((err as { orderId: string }).orderId);
    expect(createBodies).toHaveLength(2);
    expect(createBodies[1]).toEqual(createBodies[0]);
  });

  it("aceita sem erro avisos que não são do site: simulação do painel, outros tópicos e outras vendas", async () => {
    expect((await webhook("123456")).status).toBe("IGNORED");
    expect((await webhook("555", "merchant_order")).status).toBe("IGNORED");
    payments.set("777", {
      id: 777,
      status: "approved",
      external_reference: "venda-de-fora",
      transaction_amount: 10,
      date_of_expiration: "",
    });
    const outside = await webhook("777");
    expect(outside.status).toBe("IGNORED");
    const event = await prisma.webhookEvent.findUniqueOrThrow({ where: { id: outside.webhookEventId } });
    expect(event.status).toBe(WebhookStatus.PROCESSED);
  });

  it("em produção, só abre o checkout com token de produção e chave do webhook", async () => {
    await getSiteSettings();
    await prisma.siteSettings.update({ where: { id: "default" }, data: { salesEnabled: true } });
    vi.stubEnv("APP_ENV", "production");
    vi.stubEnv("SALES_ENABLED", "true");
    vi.stubEnv("RECEIVING_ACCOUNT_READY", "true");
    expect((await getOperationalGuards()).ticketCheckoutEnabled).toBe(true);

    vi.stubEnv("MP_ACCESS_TOKEN", "TEST-123");
    expect((await getOperationalGuards()).ticketCheckoutEnabled).toBe(false);

    vi.stubEnv("MP_ACCESS_TOKEN", "APP_USR-fake");
    vi.stubEnv("MP_WEBHOOK_SECRET", "");
    expect((await getOperationalGuards()).ticketCheckoutEnabled).toBe(false);
    await prisma.siteSettings.update({ where: { id: "default" }, data: { salesEnabled: false } });
  });

  it("painel mostra a conta e o que falta sem expor segredos", async () => {
    const status = await getPaymentSetupStatus();
    expect(status.accountId).toBe("998877");
    expect(status.checks.find((c) => c.label === "Conta recebedora conferida")?.ok).toBe(true);
    const serialized = JSON.stringify(status);
    expect(serialized).not.toContain("APP_USR-fake");
    expect(serialized).not.toContain(process.env.MP_WEBHOOK_SECRET!);
  });
});
