import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EventStatus,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentProvider,
  RefundStatus,
  ReservationStatus,
  TicketStatus,
  UserRole,
  WebhookStatus,
} from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { createTicketOrder } from "@/lib/orders/service";
import {
  applyVerifiedPaymentUpdate,
  createOrReusePixPaymentForOrder,
  processMercadoPagoWebhook,
  refreshPendingPixPayment,
  releaseExpiredReservations,
} from "@/lib/payments/service";
import {
  createCancellationRequest,
  decideCancellationAndRefund,
  syncProcessingRefunds,
} from "@/lib/cancellations/service";
import { buildMercadoPagoSignatureHeader, resolvePixPaymentGateway } from "@/lib/payments/provider";
import { getPaymentSetupStatus } from "@/lib/payments/status";
import { getOperationalGuards, getSiteSettings } from "@/lib/settings/settings";

interface FakeOrder {
  id: string;
  user_id?: string;
  external_reference: string;
  total_amount: string;
  total_paid_amount?: string;
  country_code: string;
  status: string;
  status_detail: string;
  transactions: {
    payments: Array<{
      id: string;
      amount: string;
      paid_amount?: string;
      status: string;
      status_detail: string;
      payment_method: Record<string, string>;
    }>;
    refunds?: Array<{ id: string; transaction_id: string; amount: string; status: string }>;
  };
}

type CreateMode = "ok" | "http500" | "rejected402" | "slowQr" | "neverQr" | "instantApproval" | "lostResponse";

/** Mercado Pago de mentira: responde à API de Orders com as regras que o site precisa respeitar. */
describe("Pix pela API de Orders do Mercado Pago (API simulada, PostgreSQL real)", () => {
  const orders = new Map<string, FakeOrder>();
  const byKey = new Map<string, { body: string; id: string }>();
  const calls: Array<{ method: string; path: string; key: string | null; body: Record<string, unknown> | null }> = [];
  let createMode: CreateMode = "ok";
  let refundStatus = "processed";
  let hiddenQrReads = 0;
  let accountLookupFails = false;
  let seq = Date.now();

  const setStatus = (order: FakeOrder, status: string, detail: string) => {
    order.status = status;
    order.status_detail = detail;
    order.transactions.payments[0].status = status;
    order.transactions.payments[0].status_detail = detail;
  };
  const pay = (order: FakeOrder) => {
    setStatus(order, "processed", "accredited");
    order.total_paid_amount = order.total_amount;
    order.transactions.payments[0].paid_amount = order.total_amount;
  };
  const withoutQr = (order: FakeOrder) => {
    const copy = structuredClone(order);
    copy.status = "processing";
    copy.status_detail = "in_process";
    copy.transactions.payments[0].status = "processing";
    copy.transactions.payments[0].payment_method = { id: "pix", type: "bank_transfer" };
    return copy;
  };

  async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const key = new Headers(init?.headers).get("x-idempotency-key");
    const rawBody = init?.body ? String(init.body) : "";
    const body = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null;
    const json = (data: unknown, status = 200) => Response.json(data, { status });
    const fail = (status: number, code: string) => json({ errors: [{ code, message: code }] }, status);
    calls.push({ method, path: url.pathname, key, body });

    if (url.pathname === "/users/me" && accountLookupFails) return fail(500, "internal_error");
    if (url.pathname === "/users/me") return json({ id: 998877, nickname: "ATLETICA" });
    if (method === "POST" && !key) return fail(400, "empty_required_header");

    if (url.pathname === "/v1/orders" && method === "GET") {
      const reference = url.searchParams.get("external_reference");
      return json({ data: [...orders.values()].filter((o) => o.external_reference === reference).map(withoutQr) });
    }

    if (url.pathname === "/v1/orders" && method === "POST") {
      if (createMode === "http500") {
        createMode = "ok";
        return json({ errors: [{ code: "internal_error", message: "payer comprador@x.com" }] }, 500);
      }
      const repeated = byKey.get(key!);
      if (repeated) {
        return repeated.body === rawBody ? json(orders.get(repeated.id), 201) : fail(409, "idempotency_key_already_used");
      }
      const sent = body as { total_amount: string; external_reference: string; transactions: { payments: Array<{ amount: string }> } };
      const id = `ORD01TEST${(seq += 1)}`;
      const order: FakeOrder = {
        id,
        user_id: "998877",
        external_reference: sent.external_reference,
        total_amount: sent.total_amount,
        country_code: "BRA",
        status: "action_required",
        status_detail: "waiting_transfer",
        transactions: {
          payments: [
            {
              id: `PAY01TEST${seq}`,
              amount: sent.transactions.payments[0].amount,
              status: "action_required",
              status_detail: "waiting_transfer",
              payment_method: {
                id: "pix",
                type: "bank_transfer",
                qr_code: `000201PIX${seq}`,
                qr_code_base64: "",
                ticket_url: "https://mercadopago.exemplo/pix",
              },
            },
          ],
        },
      };
      orders.set(id, order);
      byKey.set(key!, { body: rawBody, id });
      const mode = createMode;
      createMode = "ok";
      if (mode === "rejected402") {
        setStatus(order, "failed", "failed");
        return json({ errors: [{ code: "failed" }], data: order }, 402);
      }
      if (mode === "lostResponse") throw new TypeError("fetch failed");
      if (mode === "instantApproval") {
        pay(order);
        return json(order, 201);
      }
      if (mode === "slowQr" || mode === "neverQr") {
        hiddenQrReads = mode === "slowQr" ? 1 : 1000;
        return json(withoutQr(order), 201);
      }
      return json(order, 201);
    }

    const [, , , id, operation] = url.pathname.split("/");
    const order = url.pathname.startsWith("/v1/orders/") ? orders.get(id) : undefined;
    if (!order) return fail(404, "order_not_found");
    if (operation === "cancel") {
      if (order.status !== "action_required") return fail(409, "cannot_cancel_order");
      setStatus(order, "canceled", "canceled");
      return json(order);
    }
    if (operation === "refund") {
      if (order.status === "refunded") return fail(409, "order_already_refunded");
      if (order.status !== "processed") return fail(409, "cannot_refund_order");
      const payment = order.transactions.payments[0];
      order.transactions.refunds = [
        { id: `REF01TEST${(seq += 1)}`, transaction_id: payment.id, amount: payment.amount, status: refundStatus },
      ];
      if (refundStatus === "processed") setStatus(order, "refunded", "refunded");
      return json(order, 201);
    }
    if (hiddenQrReads > 0) {
      hiddenQrReads -= 1;
      return json(withoutQr(order));
    }
    return json(order);
  }

  beforeEach(async () => {
    vi.stubEnv("PAYMENT_MODE", "mercadopago");
    vi.stubEnv("MP_CREDENTIALS", "test");
    vi.stubEnv("MP_ACCESS_TOKEN", "APP_USR-fake");
    vi.stubEnv("MP_RECEIVING_ACCOUNT_ID", "998877");
    vi.stubEnv("APP_BASE_URL", "https://site.exemplo");
    vi.stubGlobal("fetch", vi.fn(fakeFetch));
    orders.clear();
    byKey.clear();
    calls.length = 0;
    createMode = "ok";
    refundStatus = "processed";
    hiddenQrReads = 0;
    accountLookupFails = false;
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
      buyerName: "Compradora Pix Teste",
      buyerEmail: `pix-${suffix}@teste.local`,
      eventId: event.id,
      items: [{ ticketLotId: lotId, quantity: 1 }],
    });
    return { ...result, lotId, mpOrder: orders.get(result.paymentAttempt.providerOrderId!)! };
  }

  /** Compra em que o Pix falhou: o pedido existe e a reserva continua de pé. */
  async function buyTicketWithFailedPix() {
    const err = (await buyTicket().catch((e: unknown) => e)) as Error & { orderId: string };
    expect(err).toBeInstanceOf(Error);
    return { error: err, orderId: err.orderId };
  }

  function webhook(
    dataId: string,
    options: { type?: string; action?: string; eventId?: string | null; version?: number; signAs?: "raw" | "lower" } = {}
  ) {
    const requestId = `req-${Math.random()}`;
    return processMercadoPagoWebhook({
      xSignature: buildMercadoPagoSignatureHeader({
        dataId,
        requestId,
        ts: String(Date.now()),
        secret: process.env.MP_WEBHOOK_SECRET!,
        keepCase: options.signAs === "raw",
      }),
      xRequestId: requestId,
      queryDataId: dataId,
      payload: {
        ...(options.eventId === null ? {} : { id: options.eventId ?? `evt-${Math.random()}` }),
        type: options.type ?? "order",
        action: options.action ?? "order.processed",
        data: { id: dataId, ...(options.version ? { version: options.version } : {}) },
      },
    });
  }

  const expireReservation = (orderId: string) =>
    prisma.order.update({
      where: { id: orderId },
      data: { reservationExpiresAt: new Date(Date.now() - 1000) },
    });
  const siteOrder = (id: string) => prisma.order.findUniqueOrThrow({ where: { id } });
  const lot = (id: string) => prisma.ticketLot.findUniqueOrThrow({ where: { id } });
  const attemptsOf = (orderId: string) =>
    prisma.paymentAttempt.findMany({ where: { orderId }, orderBy: { createdAt: "asc" } });
  const creations = () => calls.filter((c) => c.method === "POST" && c.path === "/v1/orders");

  async function createAdmin() {
    return prisma.user.create({
      data: { name: "Admin", email: `admin-${Math.random()}@teste.local`, role: UserRole.ADMIN },
    });
  }

  async function approveCancellation(order: { id: string; userId: string }) {
    const admin = await createAdmin();
    const request = await createCancellationRequest({
      orderId: order.id,
      userId: order.userId,
      reason: "Não vou mais conseguir ir",
    });
    return () =>
      decideCancellationAndRefund({
        cancellationRequestId: request.id,
        adminUserId: admin.id,
        adminRole: UserRole.ADMIN,
        decision: "APPROVE_WITH_REFUND",
        adminDecisionNote: "Aprovado no teste",
      });
  }

  describe("criação", () => {
    it("envia a order no formato da API de Orders e guarda order e transação em campos separados", async () => {
      const { order, paymentAttempt, mpOrder } = await buyTicket();
      expect(creations()).toHaveLength(1);
      expect(creations()[0].key).toBe(paymentAttempt.idempotencyKey);
      expect(creations()[0].body).toEqual({
        type: "online",
        processing_mode: "automatic",
        external_reference: order.id,
        total_amount: "40.00",
        description: `Atlética Delírio - Pedido ${order.code}`,
        payer: { email: order.buyerEmailSnapshot, first_name: "Compradora", last_name: "Pix Teste" },
        transactions: {
          payments: [
            { amount: "40.00", expiration_time: "PT30M", payment_method: { id: "pix", type: "bank_transfer" } },
          ],
        },
      });
      expect(paymentAttempt.providerOrderId).toBe(mpOrder.id);
      expect(paymentAttempt.providerPaymentId).toBe(mpOrder.transactions.payments[0].id);
      expect(paymentAttempt.pixQrCode).toMatch(/^000201PIX/);
      expect(paymentAttempt.pixQrCodeBase64!.length).toBeGreaterThan(100);
      expect(paymentAttempt.pixTicketUrl).toBe("https://mercadopago.exemplo/pix");
      expect(paymentAttempt.receivingAccountId).toBe("998877");
      expect(paymentAttempt.expiresAt).toEqual(order.reservationExpiresAt);
    });

    it("espera o QR Code quando a order ainda está em processamento", async () => {
      createMode = "slowQr";
      const { paymentAttempt } = await buyTicket();
      expect(paymentAttempt.status).toBe(PaymentAttemptStatus.PENDING);
      expect(paymentAttempt.pixQrCode).toMatch(/^000201PIX/);
      expect(creations()).toHaveLength(1);
    });

    it("se o QR Code demorar demais, retoma a mesma order na nova tentativa", async () => {
      createMode = "neverQr";
      const { orderId } = await buyTicketWithFailedPix();
      const [failed] = await attemptsOf(orderId);
      expect(failed.status).toBe(PaymentAttemptStatus.ERROR);
      expect(failed.providerOrderId).toMatch(/^ORD/);
      hiddenQrReads = 0;
      const recovered = await createOrReusePixPaymentForOrder(orderId);
      expect(recovered.providerOrderId).toBe(failed.providerOrderId);
      expect(recovered.pixQrCode).toMatch(/^000201PIX/);
      expect(creations()).toHaveLength(1);
    });

    it("após erro 500, repete o mesmo corpo com a mesma chave e não mostra detalhe técnico", async () => {
      createMode = "http500";
      const { error, orderId } = await buyTicketWithFailedPix();
      const detail = (await attemptsOf(orderId))[0].rawStatusDetail;
      expect(detail).toContain("internal_error");
      expect(detail).not.toContain("comprador@");
      expect(error.message).not.toMatch(/Mercado Pago|500/);
      await createOrReusePixPaymentForOrder(orderId);
      expect(creations()).toHaveLength(2);
      expect(creations()[1].body).toEqual(creations()[0].body);
      expect(creations()[1].key).toBe(creations()[0].key);
    });

    it("se a resposta se perder, encontra a order pela referência em vez de cobrar de novo", async () => {
      createMode = "lostResponse";
      const { orderId } = await buyTicketWithFailedPix();
      const recovered = await createOrReusePixPaymentForOrder(orderId);
      expect(orders.size).toBe(1);
      expect(recovered.providerOrderId).toBe([...orders.keys()][0]);
      expect(recovered.pixQrCode).toMatch(/^000201PIX/);
      expect(creations()).toHaveLength(1);
    });

    it("cobrança recusada fica como recusada e a próxima tentativa usa chave nova", async () => {
      createMode = "rejected402";
      const { orderId } = await buyTicketWithFailedPix();
      expect((await attemptsOf(orderId))[0].status).toBe(PaymentAttemptStatus.REJECTED);
      expect((await siteOrder(orderId)).status).toBe(OrderStatus.PENDING_PAYMENT);

      const second = await createOrReusePixPaymentForOrder(orderId);
      expect(second.status).toBe(PaymentAttemptStatus.PENDING);
      expect(creations()[1].key).not.toBe(creations()[0].key);
    });

    it("cobrança aprovada já na criação confirma o pedido sem depender do webhook", async () => {
      createMode = "instantApproval";
      const { order, paymentAttempt } = await buyTicket();
      expect(paymentAttempt.status).toBe(PaymentAttemptStatus.APPROVED);
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.PAID);
      expect(await prisma.ticket.count({ where: { orderId: order.id } })).toBe(1);
    });

    it("webhook que chega antes da resposta da criação não é desfeito por ela", async () => {
      const realFetch = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
        const response = await realFetch(input, init);
        if (init?.method === "POST" && String(input).endsWith("/v1/orders")) {
          const [created] = [...orders.values()];
          pay(created);
          await webhook(created.id);
        }
        return response;
      });
      const { order, paymentAttempt } = await buyTicket();
      expect(paymentAttempt.status).toBe(PaymentAttemptStatus.APPROVED);
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.PAID);
      expect(await prisma.ticket.count({ where: { orderId: order.id } })).toBe(1);
    });

    it("se a reserva cair durante a criação, cancela a cobrança em vez de mostrá-la", async () => {
      const realFetch = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
        const response = await realFetch(input, init);
        if (init?.method === "POST" && String(input).endsWith("/v1/orders")) {
          const [created] = [...orders.values()];
          await expireReservation(created.external_reference);
          await releaseExpiredReservations();
        }
        return response;
      });
      await expect(buyTicket()).rejects.toThrow();
      const [created] = [...orders.values()];
      expect(created.status).toBe("canceled");
      const [attempt] = await attemptsOf(created.external_reference);
      expect(attempt.status).toBe(PaymentAttemptStatus.EXPIRED);
      expect(attempt.providerOrderId).toBe(created.id);
    });
  });

  describe("notificações", () => {
    it("aprovação confirma o pedido e dá baixa uma única vez, mesmo com avisos repetidos e simultâneos", async () => {
      const { order, mpOrder, lotId } = await buyTicket();
      pay(mpOrder);
      await Promise.all([
        webhook(mpOrder.id, { eventId: "evt-igual" }),
        webhook(mpOrder.id, { eventId: "evt-igual" }),
        webhook(mpOrder.id),
        webhook(mpOrder.id),
      ]);
      expect((await webhook(mpOrder.id, { eventId: "evt-igual" })).status).toBe("IGNORED_DUPLICATE");
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.PAID);
      expect(await prisma.ticket.count({ where: { orderId: order.id } })).toBe(1);
      expect(await lot(lotId)).toMatchObject({ quantityReserved: 0, quantitySold: 1 });
      expect(await prisma.emailLog.count({ where: { orderId: order.id, template: "order_confirmed" } })).toBe(1);
    });

    it("consulta atrasada, ainda pendente, não desfaz pagamento nem reabre cobrança encerrada", async () => {
      const paid = await buyTicket();
      const stalePaid = await resolvePixPaymentGateway().fetchPayment(paid.paymentAttempt);
      pay(paid.mpOrder);
      await webhook(paid.mpOrder.id);
      await applyVerifiedPaymentUpdate(stalePaid);
      expect((await siteOrder(paid.order.id)).status).toBe(OrderStatus.PAID);
      expect((await attemptsOf(paid.order.id))[0].status).toBe(PaymentAttemptStatus.APPROVED);

      const expired = await buyTicket();
      const staleExpired = await resolvePixPaymentGateway().fetchPayment(expired.paymentAttempt);
      setStatus(expired.mpOrder, "expired", "expired");
      await webhook(expired.mpOrder.id);
      await applyVerifiedPaymentUpdate(staleExpired);
      expect((await siteOrder(expired.order.id)).status).toBe(OrderStatus.EXPIRED);
      expect((await attemptsOf(expired.order.id))[0].status).toBe(PaymentAttemptStatus.EXPIRED);
    });

    it("guarda do aviso só o necessário, sem dados pessoais do comprador", async () => {
      const { mpOrder } = await buyTicket();
      const requestId = "req-pii";
      const result = await processMercadoPagoWebhook({
        xSignature: buildMercadoPagoSignatureHeader({
          dataId: mpOrder.id,
          requestId,
          ts: "1",
          secret: process.env.MP_WEBHOOK_SECRET!,
        }),
        xRequestId: requestId,
        queryDataId: mpOrder.id,
        payload: {
          id: `evt-pii-${Math.random()}`,
          type: "order",
          action: "order.updated",
          data: { id: mpOrder.id, status: "action_required", payer: { email: "segredo@pessoa.com" } },
        },
      });
      const saved = await prisma.webhookEvent.findUniqueOrThrow({ where: { id: result.webhookEventId } });
      expect(saved.payloadJson).toMatchObject({ type: "order", data: { id: mpOrder.id, status: "action_required" } });
      expect(JSON.stringify(saved.payloadJson)).not.toContain("segredo@pessoa.com");
    });

    it("aviso sem id próprio é reconhecido como repetido pela versão da order", async () => {
      const { mpOrder } = await buyTicket();
      const action = "order.action_required";
      expect((await webhook(mpOrder.id, { eventId: null, version: 2, action })).status).toBe("PROCESSED");
      expect((await webhook(mpOrder.id, { eventId: null, version: 2, action })).status).toBe("IGNORED_DUPLICATE");
      expect((await webhook(mpOrder.id, { eventId: null, version: 3, action })).status).toBe("PROCESSED");
    });

    it("aceita a assinatura com o ID original ou em minúsculas e recusa assinatura errada", async () => {
      const { mpOrder } = await buyTicket();
      expect((await webhook(mpOrder.id, { signAs: "raw" })).status).toBe("PROCESSED");
      expect((await webhook(mpOrder.id, { signAs: "lower" })).status).toBe("PROCESSED");
      const readsBefore = calls.length;
      await expect(
        processMercadoPagoWebhook({
          xSignature: `ts=1,v1=${"0".repeat(64)}`,
          xRequestId: "req-falso",
          queryDataId: mpOrder.id,
          payload: { id: "evt-falso", type: "order", data: { id: mpOrder.id } },
        })
      ).rejects.toMatchObject({ status: 401 });
      expect(calls.length).toBe(readsBefore);
    });

    it("confia na consulta ao provedor, não no status escrito no aviso", async () => {
      const { order, mpOrder } = await buyTicket();
      await webhook(mpOrder.id, { action: "order.processed" });
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.PENDING_PAYMENT);
    });

    it.each([
      ["valor da cobrança", (o: FakeOrder) => (o.transactions.payments[0].amount = "1.00")],
      ["valor total da order", (o: FakeOrder) => (o.total_amount = "1.00")],
      ["valor pago", (o: FakeOrder) => (o.transactions.payments[0].paid_amount = "1.00")],
      ["conta recebedora", (o: FakeOrder) => (o.user_id = "111")],
      ["referência", (o: FakeOrder) => (o.external_reference = "outro-pedido")],
      ["país", (o: FakeOrder) => (o.country_code = "ARG")],
    ])("não libera o pedido se divergir: %s", async (_label, tamper) => {
      const { order, mpOrder } = await buyTicket();
      pay(mpOrder);
      tamper(mpOrder);
      await expect(webhook(mpOrder.id)).rejects.toMatchObject({ status: 422 });
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.PENDING_PAYMENT);
      expect(await prisma.ticket.count({ where: { orderId: order.id } })).toBe(0);
    });

    it("se a order vier sem a conta, confere a conta dona do token", async () => {
      const { order, mpOrder } = await buyTicket();
      pay(mpOrder);
      delete mpOrder.user_id;
      await webhook(mpOrder.id);
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.PAID);
      expect((await attemptsOf(order.id))[0].receivingAccountId).toBe("998877");
    });

    it("sem conseguir descobrir a conta recebedora, pede novo aviso em vez de liberar o pedido", async () => {
      const { order, mpOrder } = await buyTicket();
      pay(mpOrder);
      delete mpOrder.user_id;
      accountLookupFails = true;
      await expect(webhook(mpOrder.id, { eventId: "evt-conta" })).rejects.toMatchObject({ status: 503 });
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.PENDING_PAYMENT);
      accountLookupFails = false;
      expect((await webhook(mpOrder.id, { eventId: "evt-conta" })).status).toBe("PROCESSED");
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.PAID);
    });

    it("recusa mantém a reserva e permite gerar outro Pix", async () => {
      const { order, mpOrder, lotId } = await buyTicket();
      setStatus(mpOrder, "failed", "failed");
      await webhook(mpOrder.id, { action: "order.failed" });
      expect((await attemptsOf(order.id))[0].status).toBe(PaymentAttemptStatus.REJECTED);
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.PENDING_PAYMENT);
      expect((await lot(lotId)).quantityReserved).toBe(1);
      expect((await createOrReusePixPaymentForOrder(order.id)).providerOrderId).not.toBe(mpOrder.id);
    });

    it.each([
      ["failed", "expired"],
      ["canceled", "expired"],
      ["expired", "expired"],
    ])("expiração no provedor (%s/%s) libera a reserva", async (status, detail) => {
      const { order, mpOrder, lotId } = await buyTicket();
      setStatus(mpOrder, status, detail);
      await webhook(mpOrder.id, { action: "order.expired" });
      await webhook(mpOrder.id, { action: "order.expired" });
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.EXPIRED);
      expect(await lot(lotId)).toMatchObject({ quantityReserved: 0, quantitySold: 0 });
    });

    it("cancelamento no provedor não libera ingresso", async () => {
      const { order, mpOrder } = await buyTicket();
      setStatus(mpOrder, "canceled", "canceled");
      await webhook(mpOrder.id, { action: "order.canceled" });
      expect((await attemptsOf(order.id))[0].status).toBe(PaymentAttemptStatus.CANCELLED);
      expect(await prisma.ticket.count({ where: { orderId: order.id } })).toBe(0);
    });

    it("aceita sem erro avisos que não são do site: simulação do painel, outros tópicos e outras vendas", async () => {
      expect((await webhook("ORD00SIMULACAO")).status).toBe("IGNORED");
      expect((await webhook("555", { type: "payment", action: "payment.updated" })).status).toBe("IGNORED");
      const { mpOrder } = await buyTicket();
      const outsideOrder = { ...structuredClone(mpOrder), id: "ORD0DEFORA", external_reference: "venda-de-fora" };
      orders.set(outsideOrder.id, outsideOrder);
      const outside = await webhook(outsideOrder.id);
      expect(outside.status).toBe("IGNORED");
      const event = await prisma.webhookEvent.findUniqueOrThrow({ where: { id: outside.webhookEventId } });
      expect(event.status).toBe(WebhookStatus.PROCESSED);
    });
  });

  describe("prazo da reserva", () => {
    it("confirma pela página do pedido se o webhook não chegar, sem consultar a cada atualização", async () => {
      const { order, paymentAttempt, mpOrder } = await buyTicket();
      pay(mpOrder);
      const reads = () => calls.filter((c) => c.method === "GET").length;
      expect(await refreshPendingPixPayment(order.id)).toBe(false);
      expect(reads()).toBe(0);

      await prisma.paymentAttempt.update({
        where: { id: paymentAttempt.id },
        data: { lastCheckedAt: new Date(Date.now() - 60_000) },
      });
      const results = await Promise.all([refreshPendingPixPayment(order.id), refreshPendingPixPayment(order.id)]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(reads()).toBe(1);
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.PAID);
    });

    it("cancela a order no Mercado Pago quando a reserva vence", async () => {
      const { order, mpOrder } = await buyTicket();
      await expireReservation(order.id);
      await releaseExpiredReservations();
      expect(mpOrder.status).toBe("canceled");
      const cancel = calls.find((c) => c.path === `/v1/orders/${mpOrder.id}/cancel`);
      expect(cancel?.key).toBeTruthy();
    });

    it("pagamento após o prazo devolve a vaga, não emite ingresso e vai para reconciliação", async () => {
      const { order, mpOrder, lotId } = await buyTicket();
      await expireReservation(order.id);
      pay(mpOrder);
      await webhook(mpOrder.id);
      await webhook(mpOrder.id);

      expect((await siteOrder(order.id)).status).toBe(OrderStatus.NEEDS_RECONCILIATION);
      expect(await lot(lotId)).toMatchObject({ quantityReserved: 0, quantitySold: 0 });
      expect(await prisma.ticket.count({ where: { orderId: order.id } })).toBe(0);
      expect(
        await prisma.inventoryReservation.count({ where: { orderId: order.id, status: ReservationStatus.ACTIVE } })
      ).toBe(0);
    });
  });

  describe("reembolso", () => {
    async function buyPaidTicket() {
      const bought = await buyTicket();
      pay(bought.mpOrder);
      await webhook(bought.mpOrder.id);
      return bought;
    }

    it("reembolso total vai sem corpo para a order e devolve a vaga uma única vez", async () => {
      const { order, mpOrder, lotId } = await buyPaidTicket();
      const { refund } = await (await approveCancellation(order))();
      const sent = calls.filter((c) => c.path === `/v1/orders/${mpOrder.id}/refund`);
      expect(sent).toHaveLength(1);
      expect(sent[0].body).toBeNull();
      expect(sent[0].key).toBe(refund!.idempotencyKey);
      expect(refund!.status).toBe(RefundStatus.APPROVED);
      expect(refund!.providerRefundId).toBe(mpOrder.transactions.refunds![0].id);

      await webhook(mpOrder.id, { action: "order.refunded" });
      await webhook(mpOrder.id, { action: "order.refunded" });
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.REFUNDED);
      expect((await attemptsOf(order.id))[0].status).toBe(PaymentAttemptStatus.APPROVED);
      expect((await lot(lotId)).quantitySold).toBe(0);
      expect(await prisma.ticket.count({ where: { orderId: order.id, status: TicketStatus.REFUNDED } })).toBe(1);
    });

    it("reembolso em processamento é concluído pelo aviso da order", async () => {
      refundStatus = "processing";
      const { order, mpOrder } = await buyPaidTicket();
      const { refund } = await (await approveCancellation(order))();
      expect(refund!.status).toBe(RefundStatus.PROCESSING);

      mpOrder.transactions.refunds![0].status = "processed";
      setStatus(mpOrder, "refunded", "refunded");
      await webhook(mpOrder.id, { action: "order.refunded" });
      expect((await prisma.refund.findUniqueOrThrow({ where: { id: refund!.id } })).status).toBe(RefundStatus.APPROVED);
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.REFUNDED);
    });

    it("reembolso recusado depois de em processamento aparece como falha", async () => {
      refundStatus = "processing";
      const { order, mpOrder } = await buyPaidTicket();
      const { refund } = await (await approveCancellation(order))();
      mpOrder.transactions.refunds![0].status = "failed";
      await syncProcessingRefunds({ orderId: order.id });
      expect((await prisma.refund.findUniqueOrThrow({ where: { id: refund!.id } })).status).toBe(RefundStatus.FAILED);
    });

    it("se a resposta do reembolso se perder, repete com a mesma chave e reconhece o que já foi devolvido", async () => {
      const { order, mpOrder } = await buyPaidTicket();
      const decide = await approveCancellation(order);
      const realFetch = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
        await realFetch(input, init);
        throw new TypeError("fetch failed");
      });
      await expect(decide()).rejects.toMatchObject({ status: 502 });
      vi.stubGlobal("fetch", realFetch);
      const [unconfirmed] = await prisma.refund.findMany({ where: { orderId: order.id } });
      expect(unconfirmed.status).toBe(RefundStatus.PENDING);

      const { refund } = await decide();
      expect(refund!.id).toBe(unconfirmed.id);
      const keys = calls.filter((c) => c.path.endsWith("/refund")).map((c) => c.key);
      expect(keys).toEqual([keys[0], keys[0]]);
      expect(refund!.status).toBe(RefundStatus.APPROVED);
      expect(refund!.providerRefundId).toBe(mpOrder.transactions.refunds![0].id);
      expect(mpOrder.transactions.refunds).toHaveLength(1);
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.REFUNDED);
    });

    it("reembolso parcial informa a transação e o valor", async () => {
      const { mpOrder } = await buyPaidTicket();
      const payment = mpOrder.transactions.payments[0];
      await resolvePixPaymentGateway().createRefund({
        providerOrderId: mpOrder.id,
        providerPaymentId: payment.id,
        amountCents: 1050,
        partial: true,
        idempotencyKey: "parcial-1",
      });
      expect(calls.at(-1)?.body).toEqual({ transactions: [{ id: payment.id, amount: "10.50" }] });
    });

    it("cobrança antiga, sem order, não é confundida com uma order e orienta o estorno manual", async () => {
      const { order, paymentAttempt } = await buyPaidTicket();
      await prisma.paymentAttempt.update({
        where: { id: paymentAttempt.id },
        data: { providerOrderId: null, providerPaymentId: `99${Date.now()}` },
      });
      const decide = await approveCancellation(order);
      calls.length = 0;
      await expect(decide()).rejects.toThrow(/API antiga/);
      expect(calls).toHaveLength(0);
      expect((await siteOrder(order.id)).status).toBe(OrderStatus.PAID);
    });
  });

  it("o banco impede a mesma order do Mercado Pago em duas cobranças", async () => {
    const { order, paymentAttempt } = await buyTicket();
    await expect(
      prisma.paymentAttempt.create({
        data: {
          orderId: order.id,
          provider: PaymentProvider.MERCADO_PAGO,
          idempotencyKey: `dup-${paymentAttempt.id}`,
          providerOrderId: paymentAttempt.providerOrderId,
          amountCents: 1,
        },
      })
    ).rejects.toMatchObject({ code: "P2002" });
  });

  describe("travas de ambiente", () => {
    afterEach(async () => {
      await prisma.siteSettings.update({ where: { id: "default" }, data: { salesEnabled: false } });
    });

    it("em produção, só abre o checkout com credenciais de produção, chave do webhook e conta conferida", async () => {
      await getSiteSettings();
      await prisma.siteSettings.update({ where: { id: "default" }, data: { salesEnabled: true } });
      const open = async () => (await getOperationalGuards()).ticketCheckoutEnabled;
      vi.stubEnv("APP_ENV", "production");
      vi.stubEnv("SALES_ENABLED", "true");
      vi.stubEnv("RECEIVING_ACCOUNT_READY", "true");
      vi.stubEnv("MP_CREDENTIALS", "production");
      expect(await open()).toBe(true);

      for (const [name, value] of [
        ["MP_CREDENTIALS", "test"],
        ["MP_CREDENTIALS", ""],
        ["MP_ACCESS_TOKEN", "TEST-123"],
        ["MP_WEBHOOK_SECRET", ""],
        ["MP_RECEIVING_ACCOUNT_ID", ""],
      ]) {
        const previous = process.env[name];
        vi.stubEnv(name, value);
        expect(await open(), `${name}=${value}`).toBe(false);
        vi.stubEnv(name, previous);
      }
    });

    it("credenciais do ambiente errado nunca chegam ao Mercado Pago", () => {
      vi.stubEnv("MP_CREDENTIALS", "production");
      expect(() => resolvePixPaymentGateway()).toThrow(/MP_CREDENTIALS/);
      vi.stubEnv("APP_ENV", "production");
      expect(() => resolvePixPaymentGateway()).not.toThrow();
      vi.stubEnv("MP_CREDENTIALS", "test");
      expect(() => resolvePixPaymentGateway()).toThrow(/MP_CREDENTIALS/);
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
});
