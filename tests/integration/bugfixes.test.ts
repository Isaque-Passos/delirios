import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as session from "@/lib/auth/session";
import { DELETE } from "@/app/api/admin/events/[id]/route";
import {
  CancellationStatus,
  EventStatus,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentProvider,
  ProductStatus,
  RefundStatus,
  ReservationStatus,
  TicketStatus,
  UserRole,
} from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { hashPassword } from "@/lib/auth/session";
import {
  createProductOrder,
  createTicketOrder,
  MAX_OPEN_ORDERS_PER_BUYER,
  OrderDomainError,
  OrderPaymentSetupError,
} from "@/lib/orders/service";
import {
  createOrReusePixPaymentForOrder,
  processMercadoPagoWebhook,
  releaseExpiredReservationsThrottled,
} from "@/lib/payments/service";
import {
  buildMercadoPagoSignatureHeader,
  getHomologationGatewayInstance,
  setCustomPixGatewayForTests,
  type CreateRefundResult,
  type PixPaymentGateway,
} from "@/lib/payments/provider";
import {
  createCancellationRequest,
  decideCancellationAndRefund,
  processPhysicalReturnRestock,
  syncProcessingRefunds,
} from "@/lib/cancellations/service";
import { generateUniqueReadableCode } from "@/lib/codes";
import { getEnv } from "@/lib/env";
import { detectImageType, readUploadedImage, saveUploadedImage } from "@/lib/uploads/storage";
import { setEmailTransportForTests } from "@/lib/email/mailer";
import { runBaseSeed } from "../../prisma/seed";

/**
 * Regressões das correções de bugs (reembolsos, Pix, pedidos/estoque, desempenho e segurança).
 * Os números entre parênteses seguem a lista de bugs da revisão.
 */
describe("Correções de bugs — regressões (PostgreSQL real)", () => {
  let adminUserId: string;
  let buyerAId: string;

  async function resetAndSeedMinimal() {
    await prisma.emailLog.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.supportMessage.deleteMany();
    await prisma.supportTicket.deleteMany();
    await prisma.refund.deleteMany();
    await prisma.cancellationRequest.deleteMany();
    await prisma.ticketCheckinLog.deleteMany();
    await prisma.ticket.deleteMany();
    await prisma.delivery.deleteMany();
    await prisma.inventoryMovement.deleteMany();
    await prisma.inventoryReservation.deleteMany();
    await prisma.webhookEvent.deleteMany();
    await prisma.paymentAttempt.deleteMany();
    await prisma.orderItem.deleteMany();
    await prisma.order.deleteMany();
    await prisma.doorkeeperAssignment.deleteMany();
    await prisma.ticketLot.deleteMany();
    await prisma.event.deleteMany();
    await prisma.productVariant.deleteMany();
    await prisma.product.deleteMany();
    await prisma.authToken.deleteMany();
    await prisma.session.deleteMany();
    await prisma.user.deleteMany();
    await prisma.rateLimitRecord.deleteMany();
    await prisma.siteSettings.deleteMany();

    await runBaseSeed(prisma);
    await prisma.siteSettings.update({
      where: { id: "default" },
      data: {
        deliveryFeeCents: 1000,
        deliveryDeadlineText: "Até 2 dias úteis em Araxá/MG",
        deliveryConfigReady: true,
        reservationTtlMinutes: 15,
      },
    });

    const pwHash = await hashPassword("TesteSeguro123!");
    const admin = await prisma.user.create({
      data: { name: "Admin Teste", email: "admin@teste.local", passwordHash: pwHash, role: UserRole.ADMIN },
    });
    const bA = await prisma.user.create({
      data: { name: "Comprador A", email: "compa@teste.local", passwordHash: pwHash, role: UserRole.BUYER },
    });
    adminUserId = admin.id;
    buyerAId = bA.id;
  }

  async function createTestEvent(capacity = 20, lotTotal = 20, priceCents = 4000) {
    return prisma.event.create({
      data: {
        slug: `festa-fix-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title: "Festa Teste Correções",
        description: "Evento de teste",
        totalCapacity: capacity,
        status: EventStatus.PUBLISHED,
        salesOpen: true,
        startsAt: new Date(Date.now() + 86_400_000),
        ticketLots: {
          create: { name: "Lote Único", priceCents, quantityTotal: lotTotal, maxPerOrder: 5, active: true },
        },
      },
      include: { ticketLots: true },
    });
  }

  it("Apaga evento sem movimento e preserva evento com ingressos", async () => {
    const empty = await createTestEvent();
    const { order } = await paidTicketOrderWithCancellation();
    const auth = vi.spyOn(session, "requireRole").mockResolvedValue({
      id: adminUserId, role: UserRole.ADMIN, name: "Admin", email: "admin@teste.local", phone: null, sessionId: "test",
    });
    const remove = (id: string) => DELETE(new Request("http://localhost", { method: "DELETE" }), {
      params: Promise.resolve({ id }),
    });
    try {
      expect((await remove(empty.id)).status).toBe(200);
      expect(auth).toHaveBeenCalledWith([UserRole.ADMIN]);
      expect((await remove(empty.id)).status).toBe(404);
      expect(await prisma.ticketLot.count({ where: { eventId: empty.id } })).toBe(0);
      expect((await remove(order.eventId!)).status).toBe(409);
      expect(await prisma.ticket.count({ where: { orderId: order.id } })).toBe(2);
    } finally {
      auth.mockRestore();
    }
  });

  async function createTestProduct(stockAvailable = 30, priceCents = 5000) {
    return prisma.product.create({
      data: {
        slug: `camiseta-fix-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: "Camiseta Teste",
        description: "Produto de teste",
        status: ProductStatus.ACTIVE,
        isConcept: false,
        basePriceCents: priceCents,
        variants: {
          create: {
            sku: `DEL-FIX-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
            label: "Preta / M",
            size: "M",
            color: "Preta",
            priceCents,
            stockAvailable,
            stockReserved: 0,
            active: true,
          },
        },
      },
      include: { variants: true },
    });
  }

  const delivery = {
    recipientName: "Comprador A",
    recipientPhone: "34999990000",
    street: "Rua Teste",
    number: "15",
    neighborhood: "Centro",
    city: "Araxá",
    state: "MG",
    zipCode: "38180-000",
  };

  async function sendWebhook(params: {
    providerPaymentId: string;
    orderId: string;
    amountCents: number;
    status: PaymentAttemptStatus;
  }) {
    getHomologationGatewayInstance().setSimulatedPayment({
      provider: PaymentProvider.HOMOLOGATION_MOCK,
      providerPaymentId: params.providerPaymentId,
      receivingAccountId: "HOMOLOG_ACCOUNT",
      externalReference: params.orderId,
      currency: "BRL",
      amountCents: params.amountCents,
      status: params.status,
      rawStatusDetail: `test_${params.status.toLowerCase()}`,
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return processMercadoPagoWebhook({
      xSignature: buildMercadoPagoSignatureHeader({
        dataId: params.providerPaymentId,
        requestId: reqId,
        ts,
        secret: process.env.MP_WEBHOOK_SECRET!,
      }),
      xRequestId: reqId,
      queryDataId: params.providerPaymentId,
      payload: {
        id: `evt-${params.providerPaymentId}-${params.status}-${reqId}`,
        action: "payment.updated",
        type: "payment",
        data: { id: params.providerPaymentId },
      },
    });
  }

  /** Gateway de homologação com reembolso controlado pelo teste. */
  function useRefundGateway(overrides: {
    createRefund: PixPaymentGateway["createRefund"];
    fetchRefund?: PixPaymentGateway["fetchRefund"];
  }) {
    const homolog = getHomologationGatewayInstance();
    setCustomPixGatewayForTests({
      provider: PaymentProvider.HOMOLOGATION_MOCK,
      createPixPayment: (input) => homolog.createPixPayment(input),
      findPaymentByExternalReference: (orderId) => homolog.findPaymentByExternalReference(orderId),
      fetchPayment: (id) => homolog.fetchPayment(id),
      createRefund: overrides.createRefund,
      fetchRefund: overrides.fetchRefund,
    });
  }

  /** Cria um pedido de ingresso pago e uma solicitação de cancelamento aberta. */
  async function paidTicketOrderWithCancellation() {
    const ev = await createTestEvent();
    const res = await createTicketOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      eventId: ev.id,
      items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 2 }],
    });
    await sendWebhook({
      providerPaymentId: res.paymentAttempt.providerPaymentId!,
      orderId: res.order.id,
      amountCents: res.order.totalCents,
      status: PaymentAttemptStatus.APPROVED,
    });
    const cancellation = await createCancellationRequest({
      orderId: res.order.id,
      userId: buyerAId,
      reason: "Não poderei comparecer ao evento",
    });
    return { order: res.order, cancellation };
  }

  beforeAll(async () => {
    await prisma.$connect();
  });

  beforeEach(async () => {
    setEmailTransportForTests(null);
    setCustomPixGatewayForTests(null);
    (globalThis as { __delirioLastRelease?: number }).__delirioLastRelease = undefined;
    await resetAndSeedMinimal();
  });

  afterAll(async () => {
    setEmailTransportForTests(null);
    setCustomPixGatewayForTests(null);
    await prisma.$disconnect();
  });

  // ---------------------------------------------------------------- Reembolsos

  it("(1) Reembolso que falhou pode ser tentado de novo com nova chave idempotente", async () => {
    const { order, cancellation } = await paidTicketOrderWithCancellation();

    let calls = 0;
    const keys: string[] = [];
    useRefundGateway({
      async createRefund(input) {
        calls += 1;
        keys.push(input.idempotencyKey);
        if (calls === 1) throw new Error("Mercado Pago reembolso erro 500: indisponível");
        return { providerRefundId: "REF-OK", status: "APPROVED", rawResponse: {} };
      },
    });

    await expect(
      decideCancellationAndRefund({
        cancellationRequestId: cancellation.id,
        adminUserId,
        adminRole: UserRole.ADMIN,
        decision: "APPROVE_WITH_REFUND",
        adminDecisionNote: "Aprovado",
      })
    ).rejects.toThrowError(/Falha ao comunicar reembolso/);

    const retry = await decideCancellationAndRefund({
      cancellationRequestId: cancellation.id,
      adminUserId,
      adminRole: UserRole.ADMIN,
      decision: "APPROVE_WITH_REFUND",
      adminDecisionNote: "Nova tentativa",
    });

    expect(retry.refund?.status).toBe(RefundStatus.APPROVED);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[1]).toMatch(/-r2$/);
    const refunds = await prisma.refund.findMany({ where: { orderId: order.id }, orderBy: { createdAt: "asc" } });
    expect(refunds.map((r) => r.status)).toEqual([RefundStatus.FAILED, RefundStatus.APPROVED]);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(OrderStatus.REFUNDED);
  });

  it("(2) Reembolso em processamento é concluído pela sincronização com o provedor", async () => {
    const { order, cancellation } = await paidTicketOrderWithCancellation();

    let providerStatus: CreateRefundResult["status"] = "PROCESSING";
    useRefundGateway({
      async createRefund() {
        return { providerRefundId: "REF-PROC", status: "PROCESSING", rawResponse: { status: "in_process" } };
      },
      async fetchRefund(input) {
        return { providerRefundId: input.providerRefundId, status: providerStatus, rawResponse: {} };
      },
    });

    const decided = await decideCancellationAndRefund({
      cancellationRequestId: cancellation.id,
      adminUserId,
      adminRole: UserRole.ADMIN,
      decision: "APPROVE_WITH_REFUND",
      adminDecisionNote: "Aprovado",
    });
    expect(decided.refund?.status).toBe(RefundStatus.PROCESSING);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(
      OrderStatus.REFUND_REQUESTED
    );

    // Ainda em processamento: nada muda
    let summary = await syncProcessingRefunds();
    expect(summary.stillProcessing).toBe(1);

    providerStatus = "APPROVED";
    summary = await syncProcessingRefunds();
    expect(summary.approved).toBe(1);

    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(OrderStatus.REFUNDED);
    expect((await prisma.cancellationRequest.findUniqueOrThrow({ where: { id: cancellation.id } })).status).toBe(
      CancellationStatus.COMPLETED
    );
    expect(await prisma.refund.count({ where: { status: RefundStatus.PROCESSING } })).toBe(0);
  });

  it("(3) Falha local depois que o provedor aceitou o reembolso não marca o reembolso como FAILED", async () => {
    const { order, cancellation } = await paidTicketOrderWithCancellation();

    useRefundGateway({
      async createRefund() {
        // Objeto circular não é serializável em JSON: força erro na transação local DEPOIS do provedor aceitar
        const circular: Record<string, unknown> = { status: "approved" };
        circular.self = circular;
        return { providerRefundId: "REF-ACEITO", status: "APPROVED", rawResponse: circular };
      },
      async fetchRefund(input) {
        return { providerRefundId: input.providerRefundId, status: "APPROVED", rawResponse: {} };
      },
    });

    await expect(
      decideCancellationAndRefund({
        cancellationRequestId: cancellation.id,
        adminUserId,
        adminRole: UserRole.ADMIN,
        decision: "APPROVE_WITH_REFUND",
        adminDecisionNote: "Aprovado",
      })
    ).rejects.toThrowError(/Sincronizar reembolsos/);

    const refund = await prisma.refund.findFirstOrThrow({ where: { orderId: order.id } });
    expect(refund.status).toBe(RefundStatus.PROCESSING);
    expect(refund.providerRefundId).toBe("REF-ACEITO");

    // A sincronização conclui os efeitos: pedido reembolsado e ingressos bloqueados na portaria
    await syncProcessingRefunds();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(OrderStatus.REFUNDED);
    const tickets = await prisma.ticket.findMany({ where: { orderId: order.id } });
    expect(tickets.every((t) => t.status === TicketStatus.REFUNDED)).toBe(true);
  });

  it("(7) Solicitação já recusada não pode ser aprovada e reembolsada depois", async () => {
    const { order, cancellation } = await paidTicketOrderWithCancellation();

    await decideCancellationAndRefund({
      cancellationRequestId: cancellation.id,
      adminUserId,
      adminRole: UserRole.ADMIN,
      decision: "REJECT",
      adminDecisionNote: "Fora do prazo",
    });

    await expect(
      decideCancellationAndRefund({
        cancellationRequestId: cancellation.id,
        adminUserId,
        adminRole: UserRole.ADMIN,
        decision: "APPROVE_WITH_REFUND",
        adminDecisionNote: "Mudei de ideia",
      })
    ).rejects.toThrowError(/Solicitação já finalizada/);

    expect(await prisma.refund.count({ where: { orderId: order.id } })).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe(OrderStatus.PAID);
  });

  it("(8) Devolução ao estoque só é aceita depois de o cancelamento ser aprovado", async () => {
    const product = await createTestProduct(5);
    const variant = product.variants[0];
    const res = await createProductOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      buyerPhone: "34999990000",
      items: [{ variantId: variant.id, quantity: 1 }],
      delivery,
    });
    await sendWebhook({
      providerPaymentId: res.paymentAttempt.providerPaymentId!,
      orderId: res.order.id,
      amountCents: res.order.totalCents,
      status: PaymentAttemptStatus.APPROVED,
    });
    const cancellation = await createCancellationRequest({
      orderId: res.order.id,
      userId: buyerAId,
      reason: "Tamanho errado",
    });

    await expect(
      processPhysicalReturnRestock({
        cancellationRequestId: cancellation.id,
        adminUserId,
        adminRole: UserRole.ADMIN,
        action: "RESTOCKED",
        notes: "Tentativa antes da aprovação",
      })
    ).rejects.toThrowError(/após aprovar o cancelamento/);

    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } })).stockAvailable).toBe(4);
  });

  it("(10) Ingresso reembolsado e não usado volta à venda no lote; ingresso usado não volta", async () => {
    const { order, cancellation } = await paidTicketOrderWithCancellation();
    const lotId = (await prisma.ticket.findFirstOrThrow({ where: { orderId: order.id } })).ticketLotId;
    expect((await prisma.ticketLot.findUniqueOrThrow({ where: { id: lotId } })).quantitySold).toBe(2);

    // Um dos dois ingressos já entrou na portaria
    const [usedTicket] = await prisma.ticket.findMany({ where: { orderId: order.id } });
    await prisma.ticket.update({
      where: { id: usedTicket.id },
      data: { status: TicketStatus.USED, usedAt: new Date() },
    });

    await decideCancellationAndRefund({
      cancellationRequestId: cancellation.id,
      adminUserId,
      adminRole: UserRole.ADMIN,
      decision: "APPROVE_WITH_REFUND",
      adminDecisionNote: "Aprovado com ingresso usado",
      allowUsedTicketOverride: true,
    });

    const lot = await prisma.ticketLot.findUniqueOrThrow({ where: { id: lotId } });
    expect(lot.quantitySold).toBe(1);

    // A vaga devolvida pode ser comprada por outra pessoa
    const event = await prisma.event.findFirstOrThrow({ where: { ticketLots: { some: { id: lotId } } } });
    await prisma.ticketLot.update({ where: { id: lotId }, data: { quantityTotal: 2 } });
    await prisma.event.update({ where: { id: event.id }, data: { totalCapacity: 2 } });
    const resale = await createTicketOrder({
      authenticatedUserId: null,
      buyerName: "Novo Comprador",
      buyerEmail: "novo@teste.local",
      eventId: event.id,
      items: [{ ticketLotId: lotId, quantity: 1 }],
    });
    expect(resale.order.status).toBe(OrderStatus.PENDING_PAYMENT);

    // Sincronizar de novo não devolve a mesma vaga duas vezes
    await syncProcessingRefunds();
    expect((await prisma.ticketLot.findUniqueOrThrow({ where: { id: lotId } })).quantitySold).toBe(1);
  });

  // ---------------------------------------------------------------- Pagamentos Pix

  it("(4)(5) Aviso atrasado de Pix antigo não expira o pedido; segundo Pix pago é sinalizado; reembolso não apaga APPROVED", async () => {
    const ev = await createTestEvent();
    const res = await createTicketOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      eventId: ev.id,
      items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 1 }],
    });
    const firstPaymentId = res.paymentAttempt.providerPaymentId!;

    // Cobrança 1 recusada -> comprador gera cobrança 2
    await sendWebhook({
      providerPaymentId: firstPaymentId,
      orderId: res.order.id,
      amountCents: res.order.totalCents,
      status: PaymentAttemptStatus.REJECTED,
    });
    const second = await createOrReusePixPaymentForOrder(res.order.id);
    expect(second.providerPaymentId).not.toBe(firstPaymentId);

    // (4) Aviso atrasado "expirado" da cobrança 1 não pode derrubar o pedido
    const stale = await sendWebhook({
      providerPaymentId: firstPaymentId,
      orderId: res.order.id,
      amountCents: res.order.totalCents,
      status: PaymentAttemptStatus.EXPIRED,
    });
    expect(stale.reconciliationResult?.note).toBe("STALE_ATTEMPT_EXPIRED");
    const stillPending = await prisma.order.findUniqueOrThrow({
      where: { id: res.order.id },
      include: { reservations: true },
    });
    expect(stillPending.status).toBe(OrderStatus.PENDING_PAYMENT);
    expect(stillPending.reservations[0].status).toBe(ReservationStatus.ACTIVE);

    // Cobrança 2 paga normalmente
    const paid = await sendWebhook({
      providerPaymentId: second.providerPaymentId!,
      orderId: res.order.id,
      amountCents: res.order.totalCents,
      status: PaymentAttemptStatus.APPROVED,
    });
    expect(paid.reconciliationResult?.note).toBe("CONFIRMED");

    // (5) Cobrança 1 também paga (cliente pagou duas vezes): sinalizada para estorno
    const duplicate = await sendWebhook({
      providerPaymentId: firstPaymentId,
      orderId: res.order.id,
      amountCents: res.order.totalCents,
      status: PaymentAttemptStatus.APPROVED,
    });
    expect(duplicate.reconciliationResult?.note).toBe("DUPLICATE_PAYMENT");
    expect(
      await prisma.auditLog.count({ where: { action: "PAYMENT_DUPLICATE_APPROVED", entityId: res.order.id } })
    ).toBe(1);

    // Aviso posterior de pagamento reembolsado (status mapeado como ERROR) não apaga o APPROVED
    await sendWebhook({
      providerPaymentId: second.providerPaymentId!,
      orderId: res.order.id,
      amountCents: res.order.totalCents,
      status: PaymentAttemptStatus.ERROR,
    });
    const attempt2 = await prisma.paymentAttempt.findFirstOrThrow({
      where: { providerPaymentId: second.providerPaymentId! },
    });
    expect(attempt2.status).toBe(PaymentAttemptStatus.APPROVED);
    expect(await prisma.ticket.count({ where: { orderId: res.order.id } })).toBe(1);
  });

  // ---------------------------------------------------------------- Pedidos e estoque

  it("(6) Falha ao gerar o Pix devolve o ID do pedido para o comprador não perder o acesso", async () => {
    const ev = await createTestEvent();
    const homolog = getHomologationGatewayInstance();
    setCustomPixGatewayForTests({
      provider: PaymentProvider.HOMOLOGATION_MOCK,
      async createPixPayment() {
        throw new Error("Mercado Pago erro 400: dados inválidos");
      },
      fetchPayment: (id) => homolog.fetchPayment(id),
      createRefund: (input) => homolog.createRefund(input),
    });

    const err = await createTicketOrder({
      authenticatedUserId: null,
      buyerName: "Visitante",
      buyerEmail: "visitante@teste.local",
      eventId: ev.id,
      items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 1 }],
    }).catch((e: unknown) => e);

    expect(err).toBeInstanceOf(OrderPaymentSetupError);
    const setupErr = err as OrderPaymentSetupError;
    expect(setupErr.message).toMatch(/Não foi possível gerar o Pix agora/);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: setupErr.orderId } });
    expect(order.status).toBe(OrderStatus.PENDING_PAYMENT);
    expect(setupErr.rawBuyerAccessToken.length).toBeGreaterThan(20);
  });

  it("(9) Pedido da loja tem limite de unidades e o comprador tem limite de pedidos em aberto", async () => {
    const product = await createTestProduct(100);
    const variant = product.variants[0];

    await expect(
      createProductOrder({
        authenticatedUserId: null,
        buyerName: "Açambarcador",
        buyerEmail: "acambarca@teste.local",
        buyerPhone: "34999990000",
        // Itens repetidos somam 15 unidades da mesma variante
        items: [
          { variantId: variant.id, quantity: 10 },
          { variantId: variant.id, quantity: 5 },
        ],
        delivery,
      })
    ).rejects.toThrowError(OrderDomainError);

    for (let i = 0; i < MAX_OPEN_ORDERS_PER_BUYER; i += 1) {
      await createProductOrder({
        authenticatedUserId: null,
        buyerName: "Açambarcador",
        buyerEmail: "acambarca@teste.local",
        buyerPhone: "34999990000",
        items: [{ variantId: variant.id, quantity: 1 }],
        delivery,
      });
    }

    await expect(
      createProductOrder({
        authenticatedUserId: null,
        buyerName: "Açambarcador",
        buyerEmail: "ACAMBARCA@teste.local",
        buyerPhone: "34999990000",
        items: [{ variantId: variant.id, quantity: 1 }],
        delivery,
      })
    ).rejects.toThrowError(/pedidos aguardando pagamento/);

    const v = await prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } });
    expect(v.stockReserved).toBe(MAX_OPEN_ORDERS_PER_BUYER);
  });

  it("(11) Código legível é gerado de novo quando já está em uso", async () => {
    let checks = 0;
    const code = await generateUniqueReadableCode("DL", async () => {
      checks += 1;
      return checks <= 2;
    });
    expect(checks).toBe(3);
    expect(code).toMatch(/^DL-[A-F0-9]{4}-[A-F0-9]{4}$/);

    await expect(generateUniqueReadableCode("DL", async () => true, 3)).rejects.toThrowError(/código único/);
  });

  // ---------------------------------------------------------------- Desempenho

  it("(12) Limpeza de reservas vencidas em páginas públicas roda no máximo uma vez a cada 30 s", async () => {
    const ev = await createTestEvent();
    const makeExpiredOrder = async (email: string) => {
      const res = await createTicketOrder({
        authenticatedUserId: null,
        buyerName: "Comprador",
        buyerEmail: email,
        eventId: ev.id,
        items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 1 }],
      });
      await prisma.order.update({
        where: { id: res.order.id },
        data: { reservationExpiresAt: new Date(Date.now() - 1000) },
      });
      return res.order.id;
    };

    const first = await makeExpiredOrder("um@teste.local");
    expect(await releaseExpiredReservationsThrottled()).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: first } })).status).toBe(OrderStatus.EXPIRED);

    const second = await makeExpiredOrder("dois@teste.local");
    expect(await releaseExpiredReservationsThrottled()).toBe(0);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: second } })).status).toBe(
      OrderStatus.PENDING_PAYMENT
    );
  });

  // ---------------------------------------------------------------- Segurança

  it("Upload do painel aceita só imagens reais e não permite ler fora da pasta de uploads", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    expect(detectImageType(png)?.ext).toBe("png");
    expect(detectImageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))?.ext).toBe("jpg");
    expect(detectImageType(Buffer.from("isto nao eh uma imagem png valida"))).toBeNull();
    expect(await readUploadedImage("../package.json")).toBeNull();
    expect(await readUploadedImage("..%2F.env")).toBeNull();
  });

  it("Upload usa o Supabase Storage quando configurado (Vercel não guarda arquivos em disco)", async () => {
    const original = {
      SUPABASE_URL: process.env.SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
      SUPABASE_STORAGE_BUCKET: process.env.SUPABASE_STORAGE_BUCKET,
    };
    const realFetch = globalThis.fetch;
    const stored = new Map<string, { body: Buffer; type: string }>();
    const calls: { url: string; method: string; headers: Record<string, string> }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url, method, headers });
      const name = url.split("/").pop()!;
      if (method === "POST") {
        stored.set(name, { body: Buffer.from(init!.body as Uint8Array), type: headers["Content-Type"] });
        return new Response(JSON.stringify({ Key: name }), { status: 200 });
      }
      const obj = stored.get(name);
      return obj ? new Response(new Uint8Array(obj.body), { status: 200 }) : new Response("{}", { status: 400 });
    }) as typeof fetch;
    try {
      process.env.SUPABASE_URL = "https://projeto.supabase.co/";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "sb_secret_teste";
      delete process.env.SUPABASE_STORAGE_BUCKET;

      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
      const url = await saveUploadedImage(png, detectImageType(png)!);
      const name = url.replace("/api/uploads/", "");
      expect(url).toMatch(/^\/api\/uploads\/[a-f0-9]{32}\.png$/);
      expect(calls[0].url).toBe(`https://projeto.supabase.co/storage/v1/object/uploads/${name}`);
      expect(calls[0].method).toBe("POST");
      expect(calls[0].headers.apikey).toBe("sb_secret_teste");
      expect(calls[0].headers.Authorization).toBeUndefined();
      expect(calls[0].headers["Content-Type"]).toBe("image/png");

      const read = await readUploadedImage(name);
      expect(read?.mime).toBe("image/png");
      expect(read?.data.equals(png)).toBe(true);
      expect(calls[1].url).toBe(`https://projeto.supabase.co/storage/v1/object/authenticated/uploads/${name}`);

      expect(await readUploadedImage("0123456789abcdef0123456789abcdef.png")).toBeNull();
      const before = calls.length;
      expect(await readUploadedImage("../segredo.png")).toBeNull();
      expect(calls.length).toBe(before);

      process.env.SUPABASE_SERVICE_ROLE_KEY = "eyJhbGciOi.legado.jwt";
      await saveUploadedImage(png, detectImageType(png)!);
      expect(calls.at(-1)!.headers.Authorization).toBe("Bearer eyJhbGciOi.legado.jwt");
    } finally {
      globalThis.fetch = realFetch;
      for (const [k, v] of Object.entries(original)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it("Segredo AUTH_SECRET é obrigatório e não pode ser o de exemplo fora do desenvolvimento", () => {
    const original = { APP_ENV: process.env.APP_ENV, AUTH_SECRET: process.env.AUTH_SECRET };
    try {
      process.env.APP_ENV = "homologation";
      delete process.env.AUTH_SECRET;
      expect(() => getEnv()).toThrowError(/AUTH_SECRET inválido/);

      process.env.AUTH_SECRET = "troque-por-um-segredo-aleatorio-de-pelo-menos-32-caracteres";
      expect(() => getEnv()).toThrowError(/de exemplo/);

      process.env.APP_ENV = "development";
      delete process.env.AUTH_SECRET;
      expect(getEnv().authSecret.length).toBeGreaterThanOrEqual(16);
    } finally {
      process.env.APP_ENV = original.APP_ENV;
      process.env.AUTH_SECRET = original.AUTH_SECRET;
    }
  });

  it("limita login por conta mesmo com IPs diferentes", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    let ip = 0;
    const client = vi.spyOn(session, "getRequestClientKey").mockImplementation(async () => `login-ip-${++ip}`);
    try {
      for (let i = 0; i < 11; i++) {
        const response = await POST(new Request("http://localhost/api/auth/login", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "admin@teste.local", password: "senha-incorreta" }),
        }));
        expect(response.status).toBe(i < 10 ? 401 : 429);
      }
    } finally { client.mockRestore(); }
  });

  it("limita links mágicos por destinatário mesmo com IPs diferentes", async () => {
    setEmailTransportForTests({ providerName: "test-mail", async deliver() { return { messageId: "test" }; } });
    const { POST } = await import("@/app/api/auth/magic-link/route");
    let ip = 0;
    const client = vi.spyOn(session, "getRequestClientKey").mockImplementation(async () => `magic-ip-${++ip}`);
    try {
      for (let i = 0; i < 4; i++) {
        const response = await POST(new Request("http://localhost/api/auth/magic-link", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "destinatario@teste.local" }),
        }));
        expect(response.status).toBe(200);
      }
      expect(await prisma.authToken.count({ where: { email: "destinatario@teste.local" } })).toBe(3);
    } finally { client.mockRestore(); }
  });

  it("trocar a senha revoga outras sessões e preserva a sessão atual", async () => {
    const { POST } = await import("@/app/api/auth/password/route");
    await prisma.user.update({ where: { id: buyerAId }, data: { passwordHash: await hashPassword("SenhaAtual123!") } });
    const current = await session.createSessionRecord({ userId: buyerAId, role: UserRole.BUYER });
    const other = await session.createSessionRecord({ userId: buyerAId, role: UserRole.BUYER });
    const signedIn = await session.resolveUserFromJwt(current.jwt);
    const auth = vi.spyOn(session, "requireSessionUser").mockResolvedValue(signedIn!);
    try {
      const response = await POST(new Request("http://localhost/api/auth/password", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword: "SenhaAtual123!", newPassword: "NovaSenha123!" }),
      }));
      expect(response.status).toBe(200);
      expect(await session.resolveUserFromJwt(other.jwt)).toBeNull();
      expect(await session.resolveUserFromJwt(current.jwt)).not.toBeNull();
    } finally { auth.mockRestore(); }
  });

  it("RLS fica ligado em todas as tabelas (bloqueia a API pública do Supabase) e o site continua lendo", async () => {
    const semRls = await prisma.$queryRaw<Array<{ relname: string }>>`
      SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity`;
    expect(semRls).toEqual([]);
    // O dono das tabelas (usuário do Prisma) ignora RLS: leituras continuam funcionando.
    await expect(prisma.user.count()).resolves.toBeGreaterThan(0);
  });

  it("Bloqueia POST de outro site na API, mas libera mesmo site e o webhook do Mercado Pago", async () => {
    const { NextRequest } = await import("next/server");
    const { middleware } = await import("@/middleware");
    const req = (path: string, headers: Record<string, string>, method = "POST") =>
      new NextRequest(`https://atleticadelirio.com.br${path}`, {
        method,
        headers: { host: "atleticadelirio.com.br", ...headers },
      });

    expect(middleware(req("/api/auth/password", { origin: "https://malicioso.example" })).status).toBe(403);
    expect(middleware(req("/api/auth/password", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(middleware(req("/api/auth/password", { origin: "https://atleticadelirio.com.br" })).status).toBe(200);
    expect(middleware(req("/api/auth/password", {})).status).toBe(200);
    expect(middleware(req("/api/products", { origin: "https://malicioso.example" }, "GET")).status).toBe(200);
    expect(
      middleware(req("/api/payments/webhook/mercadopago", { origin: "https://malicioso.example" })).status
    ).toBe(200);
  });
});
