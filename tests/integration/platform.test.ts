import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  CheckinOutcome,
  EmailStatus,
  EventStatus,
  OrderStatus,
  PaymentAttemptStatus,
  PaymentProvider,
  ProductStatus,
  RefundStatus,
  TicketStatus,
  UserRole,
} from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { hashPassword, createSessionRecord, resolveUserFromJwt } from "@/lib/auth/session";
import { createProductOrder, createTicketOrder, OrderDomainError } from "@/lib/orders/service";
import {
  applyVerifiedPaymentUpdate,
  createOrReusePixPaymentForOrder,
  PaymentDomainError,
  processMercadoPagoWebhook,
  releaseExpiredReservations,
} from "@/lib/payments/service";
import {
  buildMercadoPagoSignatureHeader,
  getHomologationGatewayInstance,
  PixGatewayAmbiguousError,
  setCustomPixGatewayForTests,
  type PixPaymentGateway,
} from "@/lib/payments/provider";
import { POST as registerRoute } from "@/app/api/auth/register/route";
import { checkInTicketAtomic, lookupTicketForDoor, TicketDomainError } from "@/lib/tickets/service";
import { adjustVariantStockManual, CatalogDomainError } from "@/lib/catalog/service";
import {
  createCancellationRequest,
  decideCancellationAndRefund,
  processPhysicalReturnRestock,
} from "@/lib/cancellations/service";
import { setEmailTransportForTests } from "@/lib/email/mailer";
import { runBaseSeed } from "../../prisma/seed";

describe("Atlética Delírio — Regras de negócio, concorrência e segurança (PostgreSQL real)", () => {
  let adminUserId: string;
  let doorkeeperUserId: string;
  let buyerAId: string;
  let buyerBId: string;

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
    const door = await prisma.user.create({
      data: { name: "Portaria Teste", email: "portaria@teste.local", passwordHash: pwHash, role: UserRole.DOORKEEPER },
    });
    const bA = await prisma.user.create({
      data: { name: "Comprador A", email: "compa@teste.local", passwordHash: pwHash, role: UserRole.BUYER },
    });
    const bB = await prisma.user.create({
      data: { name: "Comprador B", email: "compb@teste.local", passwordHash: pwHash, role: UserRole.BUYER },
    });

    adminUserId = admin.id;
    doorkeeperUserId = door.id;
    buyerAId = bA.id;
    buyerBId = bB.id;
  }

  async function createTestEvent(capacity = 10, lotTotal = 10, priceCents = 4000) {
    const ev = await prisma.event.create({
      data: {
        slug: `festa-teste-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title: "Festa Teste Delírio",
        description: "Evento de teste de integração",
        totalCapacity: capacity,
        status: EventStatus.PUBLISHED,
        salesOpen: true,
        startsAt: new Date(Date.now() + 86_400_000),
        ticketLots: {
          create: {
            name: "Lote Único",
            priceCents,
            quantityTotal: lotTotal,
            maxPerOrder: 5,
            active: true,
          },
        },
      },
      include: { ticketLots: true },
    });
    await prisma.doorkeeperAssignment.create({
      data: { userId: doorkeeperUserId, eventId: ev.id, active: true },
    });
    return ev;
  }

  async function createTestProduct(stockAvailable = 5, priceCents = 8500) {
    return prisma.product.create({
      data: {
        slug: `camiseta-teste-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: "Camiseta Oficial Teste",
        description: "Produto de teste",
        status: ProductStatus.ACTIVE,
        isConcept: false,
        basePriceCents: priceCents,
        variants: {
          create: {
            sku: `DEL-TST-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
            label: "Vinho / M",
            size: "M",
            color: "Vinho",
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

  async function sendSignedHomologWebhook(params: {
    providerPaymentId: string;
    orderId: string;
    amountCents: number;
    status: PaymentAttemptStatus;
    eventId?: string;
    action?: string;
    secret?: string;
    currency?: string;
    externalReference?: string;
  }) {
    getHomologationGatewayInstance().setSimulatedPayment({
      provider: PaymentProvider.HOMOLOGATION_MOCK,
      providerPaymentId: params.providerPaymentId,
      receivingAccountId: "HOMOLOG_ACCOUNT",
      externalReference: params.externalReference ?? params.orderId,
      currency: params.currency ?? "BRL",
      amountCents: params.amountCents,
      status: params.status,
      rawStatusDetail: `test_${params.status.toLowerCase()}`,
    });

    const ts = String(Math.floor(Date.now() / 1000));
    const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const xSignature = buildMercadoPagoSignatureHeader({
      dataId: params.providerPaymentId,
      requestId: reqId,
      ts,
      secret: params.secret ?? process.env.MP_WEBHOOK_SECRET!,
    });

    return processMercadoPagoWebhook({
      xSignature,
      xRequestId: reqId,
      queryDataId: params.providerPaymentId,
      payload: {
        id: params.eventId ?? `evt-${params.providerPaymentId}-${params.status}`,
        action: params.action ?? "payment.updated",
        type: "payment",
        data: { id: params.providerPaymentId },
      },
    });
  }

  beforeAll(async () => {
    await prisma.$connect();
  });

  beforeEach(async () => {
    setEmailTransportForTests(null);
    setCustomPixGatewayForTests(null);
    await resetAndSeedMinimal();
  });

  afterAll(async () => {
    setEmailTransportForTests(null);
    setCustomPixGatewayForTests(null);
    await prisma.$disconnect();
  });

  it("1. Compra aprovada de ingresso gera QR sem dados pessoais e confirma lote/capacidade", async () => {
    const ev = await createTestEvent(10, 10, 4500);
    const lot = ev.ticketLots[0];

    const res = await createTicketOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      eventId: ev.id,
      items: [{ ticketLotId: lot.id, quantity: 2 }],
    });

    expect(res.order.totalCents).toBe(9000);
    expect(res.order.deliveryFeeCents).toBe(0);
    expect(res.order.status).toBe(OrderStatus.PENDING_PAYMENT);

    await sendSignedHomologWebhook({
      providerPaymentId: res.paymentAttempt.providerPaymentId!,
      orderId: res.order.id,
      amountCents: 9000,
      status: PaymentAttemptStatus.APPROVED,
    });

    const updatedOrder = await prisma.order.findUnique({
      where: { id: res.order.id },
      include: { tickets: true },
    });
    expect(updatedOrder?.status).toBe(OrderStatus.PAID);
    expect(updatedOrder?.tickets).toHaveLength(2);
    expect(updatedOrder?.tickets[0].qrSecretToken).not.toContain("compa@teste.local");
    expect(updatedOrder?.tickets[0].status).toBe(TicketStatus.VALID);

    const updatedLot = await prisma.ticketLot.findUnique({ where: { id: lot.id } });
    expect(updatedLot?.quantityReserved).toBe(0);
    expect(updatedLot?.quantitySold).toBe(2);
  });

  it("2. Compra aprovada de produto com entrega em Araxá confirma baixa de estoque e registra movimentação", async () => {
    const product = await createTestProduct(5, 8000);
    const variant = product.variants[0];

    const res = await createProductOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      buyerPhone: "34999990000",
      items: [{ variantId: variant.id, quantity: 2 }],
      delivery: {
        recipientName: "Comprador A",
        recipientPhone: "34999990000",
        street: "Av. Imbiara",
        number: "100",
        neighborhood: "Centro",
        city: "Araxá",
        state: "MG",
        zipCode: "38183-000",
      },
    });

    expect(res.order.totalCents).toBe(8000 * 2 + 1000);

    const midVariant = await prisma.productVariant.findUnique({ where: { id: variant.id } });
    expect(midVariant?.stockAvailable).toBe(3);
    expect(midVariant?.stockReserved).toBe(2);

    await sendSignedHomologWebhook({
      providerPaymentId: res.paymentAttempt.providerPaymentId!,
      orderId: res.order.id,
      amountCents: res.order.totalCents,
      status: PaymentAttemptStatus.APPROVED,
    });

    const finalVariant = await prisma.productVariant.findUnique({ where: { id: variant.id } });
    expect(finalVariant?.stockAvailable).toBe(3);
    expect(finalVariant?.stockReserved).toBe(0);

    const movements = await prisma.inventoryMovement.findMany({ where: { orderId: res.order.id } });
    expect(movements.map((m) => m.type)).toEqual(["RESERVE", "SALE_CONFIRM"]);
  });

  it("3 & 4. Pix pendente mantém reserva e Pix expirado devolve estoque ao lote/produto", async () => {
    const product = await createTestProduct(3, 5000);
    const variant = product.variants[0];

    const res = await createProductOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      buyerPhone: "34999990000",
      items: [{ variantId: variant.id, quantity: 2 }],
      delivery: {
        recipientName: "Comprador A",
        recipientPhone: "34999990000",
        street: "Rua Teste",
        number: "10",
        neighborhood: "Centro",
        city: "Araxa",
        state: "MG",
        zipCode: "38180-000",
      },
    });

    // Pagamento ainda pendente
    await sendSignedHomologWebhook({
      providerPaymentId: res.paymentAttempt.providerPaymentId!,
      orderId: res.order.id,
      amountCents: res.order.totalCents,
      status: PaymentAttemptStatus.PENDING,
      eventId: "evt-pending-1",
    });

    let vState = await prisma.productVariant.findUnique({ where: { id: variant.id } });
    expect(vState?.stockAvailable).toBe(1);
    expect(vState?.stockReserved).toBe(2);

    // Pix expirado libera reserva
    await sendSignedHomologWebhook({
      providerPaymentId: res.paymentAttempt.providerPaymentId!,
      orderId: res.order.id,
      amountCents: res.order.totalCents,
      status: PaymentAttemptStatus.EXPIRED,
      eventId: "evt-expired-1",
    });

    const orderAfter = await prisma.order.findUnique({ where: { id: res.order.id } });
    expect(orderAfter?.status).toBe(OrderStatus.EXPIRED);
    vState = await prisma.productVariant.findUnique({ where: { id: variant.id } });
    expect(vState?.stockAvailable).toBe(3);
    expect(vState?.stockReserved).toBe(0);
  });

  it("5. Retentativa de criação de pagamento Pix reaproveita cobrança ativa sem duplicar", async () => {
    const ev = await createTestEvent(10, 10, 3000);
    const orderRes = await createTicketOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      eventId: ev.id,
      items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 1 }],
    });

    const retry1 = await createOrReusePixPaymentForOrder(orderRes.order.id);
    const retry2 = await createOrReusePixPaymentForOrder(orderRes.order.id);

    expect(retry1.id).toBe(orderRes.paymentAttempt.id);
    expect(retry2.id).toBe(orderRes.paymentAttempt.id);

    const count = await prisma.paymentAttempt.count({ where: { orderId: orderRes.order.id } });
    expect(count).toBe(1);
  });

  it("6 & 7 & 8. Webhook repetido é idempotente; assinatura inválida é rejeitada; valor/pedido divergente é bloqueado", async () => {
    const ev = await createTestEvent(10, 10, 4000);
    const orderRes = await createTicketOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      eventId: ev.id,
      items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 1 }],
    });

    // Assinatura inválida rejeitada
    await expect(
      sendSignedHomologWebhook({
        providerPaymentId: orderRes.paymentAttempt.providerPaymentId!,
        orderId: orderRes.order.id,
        amountCents: 4000,
        status: PaymentAttemptStatus.APPROVED,
        secret: "segredo-errado",
        eventId: "evt-invalid-sig",
      })
    ).rejects.toThrowError(PaymentDomainError);

    // Valor divergente bloqueado
    await expect(
      sendSignedHomologWebhook({
        providerPaymentId: orderRes.paymentAttempt.providerPaymentId!,
        orderId: orderRes.order.id,
        amountCents: 100,
        status: PaymentAttemptStatus.APPROVED,
        eventId: "evt-bad-amount",
      })
    ).rejects.toThrowError(/Valor do pagamento diverge/);

    const stillPending = await prisma.order.findUnique({ where: { id: orderRes.order.id } });
    expect(stillPending?.status).toBe(OrderStatus.PENDING_PAYMENT);

    // Webhook válido + duplicado
    const w1 = await sendSignedHomologWebhook({
      providerPaymentId: orderRes.paymentAttempt.providerPaymentId!,
      orderId: orderRes.order.id,
      amountCents: 4000,
      status: PaymentAttemptStatus.APPROVED,
      eventId: "evt-dup-1",
    });
    expect(w1.status).toBe("PROCESSED");

    const w2 = await sendSignedHomologWebhook({
      providerPaymentId: orderRes.paymentAttempt.providerPaymentId!,
      orderId: orderRes.order.id,
      amountCents: 4000,
      status: PaymentAttemptStatus.APPROVED,
      eventId: "evt-dup-1",
    });
    expect(w2.status).toBe("IGNORED_DUPLICATE");

    const ticketCount = await prisma.ticket.count({ where: { orderId: orderRes.order.id } });
    expect(ticketCount).toBe(1);
  });

  it("9. Pagamento tardio após expiração da reserva vai para NEEDS_RECONCILIATION sem vender acima da disponibilidade", async () => {
    const product = await createTestProduct(1, 5000);
    const variant = product.variants[0];

    const resA = await createProductOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      buyerPhone: "34999990000",
      items: [{ variantId: variant.id, quantity: 1 }],
      delivery: {
        recipientName: "Comprador A",
        recipientPhone: "34999990000",
        street: "Rua A",
        number: "1",
        neighborhood: "Centro",
        city: "Araxá",
        state: "MG",
        zipCode: "38180-000",
      },
    });

    // Força expiração da reserva de A e libera
    await prisma.order.update({
      where: { id: resA.order.id },
      data: { reservationExpiresAt: new Date(Date.now() - 10_000) },
    });
    await releaseExpiredReservations();

    // Comprador B compra a última unidade disponível
    const resB = await createProductOrder({
      authenticatedUserId: buyerBId,
      buyerName: "Comprador B",
      buyerEmail: "compb@teste.local",
      buyerPhone: "34988880000",
      items: [{ variantId: variant.id, quantity: 1 }],
      delivery: {
        recipientName: "Comprador B",
        recipientPhone: "34988880000",
        street: "Rua B",
        number: "2",
        neighborhood: "Centro",
        city: "Araxá",
        state: "MG",
        zipCode: "38180-000",
      },
    });
    await sendSignedHomologWebhook({
      providerPaymentId: resB.paymentAttempt.providerPaymentId!,
      orderId: resB.order.id,
      amountCents: resB.order.totalCents,
      status: PaymentAttemptStatus.APPROVED,
    });

    // Agora chega o pagamento tardio de A!
    await sendSignedHomologWebhook({
      providerPaymentId: resA.paymentAttempt.providerPaymentId!,
      orderId: resA.order.id,
      amountCents: resA.order.totalCents,
      status: PaymentAttemptStatus.APPROVED,
    });

    const orderA = await prisma.order.findUnique({ where: { id: resA.order.id } });
    expect(orderA?.status).toBe(OrderStatus.NEEDS_RECONCILIATION);

    const vAfter = await prisma.productVariant.findUnique({ where: { id: variant.id } });
    expect(vAfter?.stockAvailable).toBe(0);
    expect(vAfter?.stockReserved).toBe(0);
  });

  it("10. Concorrência: dois compradores disputando a última unidade de produto (PostgreSQL FOR UPDATE)", async () => {
    const product = await createTestProduct(1, 7000);
    const variant = product.variants[0];

    const delivery = {
      recipientName: "Comprador",
      recipientPhone: "34999990000",
      street: "Av. Antônio Carlos",
      number: "200",
      neighborhood: "Centro",
      city: "Araxá",
      state: "MG",
      zipCode: "38180-000",
    };

    const results = await Promise.allSettled([
      createProductOrder({
        authenticatedUserId: buyerAId,
        buyerName: "Comprador A",
        buyerEmail: "compa@teste.local",
        buyerPhone: "34999990000",
        items: [{ variantId: variant.id, quantity: 1 }],
        delivery,
      }),
      createProductOrder({
        authenticatedUserId: buyerBId,
        buyerName: "Comprador B",
        buyerEmail: "compb@teste.local",
        buyerPhone: "34988880000",
        items: [{ variantId: variant.id, quantity: 1 }],
        delivery,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const vAfter = await prisma.productVariant.findUnique({ where: { id: variant.id } });
    expect(vAfter?.stockAvailable).toBe(0);
    expect(vAfter?.stockReserved).toBe(1);
  });

  it("11. Concorrência: dois compradores disputando o último ingresso disponível", async () => {
    const ev = await createTestEvent(1, 1, 3500);
    const lotId = ev.ticketLots[0].id;

    const results = await Promise.allSettled([
      createTicketOrder({
        authenticatedUserId: buyerAId,
        buyerName: "Comprador A",
        buyerEmail: "compa@teste.local",
        eventId: ev.id,
        items: [{ ticketLotId: lotId, quantity: 1 }],
      }),
      createTicketOrder({
        authenticatedUserId: buyerBId,
        buyerName: "Comprador B",
        buyerEmail: "compb@teste.local",
        eventId: ev.id,
        items: [{ ticketLotId: lotId, quantity: 1 }],
      }),
    ]);

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);

    const lotAfter = await prisma.ticketLot.findUnique({ where: { id: lotId } });
    expect(lotAfter?.quantityReserved).toBe(1);
  });

  it("12 & 13 & 14. Portaria atômica: duas leituras simultâneas só aprovam 1 entrada; outro evento e reembolsado recusados", async () => {
    const ev1 = await createTestEvent(10, 10, 4000);
    const ev2 = await createTestEvent(10, 10, 4000);

    const orderRes = await createTicketOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      eventId: ev1.id,
      items: [{ ticketLotId: ev1.ticketLots[0].id, quantity: 1 }],
    });
    await sendSignedHomologWebhook({
      providerPaymentId: orderRes.paymentAttempt.providerPaymentId!,
      orderId: orderRes.order.id,
      amountCents: 4000,
      status: PaymentAttemptStatus.APPROVED,
    });

    const ticket = await prisma.ticket.findFirstOrThrow({ where: { orderId: orderRes.order.id } });

    // Consulta não consome o ingresso
    const lookup = await lookupTicketForDoor({
      eventId: ev1.id,
      scannedValue: ticket.qrSecretToken,
      operatorUserId: doorkeeperUserId,
      operatorRole: UserRole.DOORKEEPER,
    });
    expect(lookup.state).toBe("VALID");

    // Outro evento recusado
    const wrongEv = await checkInTicketAtomic({
      eventId: ev2.id,
      scannedValue: ticket.qrSecretToken,
      operatorUserId: doorkeeperUserId,
      operatorRole: UserRole.DOORKEEPER,
    });
    expect(wrongEv.ok).toBe(false);
    expect(wrongEv.outcome).toBe(CheckinOutcome.WRONG_EVENT);

    // Duas leituras simultâneas no evento correto -> apenas 1 entra!
    const [c1, c2] = await Promise.all([
      checkInTicketAtomic({
        eventId: ev1.id,
        scannedValue: ticket.qrSecretToken,
        operatorUserId: doorkeeperUserId,
        operatorRole: UserRole.DOORKEEPER,
      }),
      checkInTicketAtomic({
        eventId: ev1.id,
        scannedValue: ticket.qrSecretToken,
        operatorUserId: doorkeeperUserId,
        operatorRole: UserRole.DOORKEEPER,
      }),
    ]);

    const outcomes = [c1.outcome, c2.outcome].sort();
    expect(outcomes).toEqual([CheckinOutcome.ALREADY_USED, CheckinOutcome.VALID_CHECKED_IN]);

    // Ingresso cancelado / reembolsado recusado
    await prisma.ticket.update({ where: { id: ticket.id }, data: { status: TicketStatus.REFUNDED } });
    const refundedCheck = await checkInTicketAtomic({
      eventId: ev1.id,
      scannedValue: ticket.code,
      operatorUserId: doorkeeperUserId,
      operatorRole: UserRole.DOORKEEPER,
    });
    expect(refundedCheck.ok).toBe(false);
    expect(refundedCheck.outcome).toBe(CheckinOutcome.REFUNDED);
  });

  it("17. Cancelamento e reembolso repetido não devolve dinheiro duas vezes; devolução física fica separada do estoque", async () => {
    const product = await createTestProduct(3, 6000);
    const variant = product.variants[0];

    const res = await createProductOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      buyerPhone: "34999990000",
      items: [{ variantId: variant.id, quantity: 1 }],
      delivery: {
        recipientName: "Comprador A",
        recipientPhone: "34999990000",
        street: "Rua Teste",
        number: "15",
        neighborhood: "Centro",
        city: "Araxá",
        state: "MG",
        zipCode: "38180-000",
      },
    });
    await sendSignedHomologWebhook({
      providerPaymentId: res.paymentAttempt.providerPaymentId!,
      orderId: res.order.id,
      amountCents: res.order.totalCents,
      status: PaymentAttemptStatus.APPROVED,
    });

    const cancelReq = await createCancellationRequest({
      orderId: res.order.id,
      userId: buyerAId,
      reason: "Tamanho incorreto antes da entrega",
    });

    const r1 = await decideCancellationAndRefund({
      cancellationRequestId: cancelReq.id,
      adminUserId,
      adminRole: UserRole.ADMIN,
      decision: "APPROVE_WITH_REFUND",
      adminDecisionNote: "Aprovado para estorno",
    });
    const r2 = await decideCancellationAndRefund({
      cancellationRequestId: cancelReq.id,
      adminUserId,
      adminRole: UserRole.ADMIN,
      decision: "APPROVE_WITH_REFUND",
      adminDecisionNote: "Clique duplicado",
    });

    expect(r1.refund?.status).toBe(RefundStatus.APPROVED);
    expect("reusedExistingRefund" in r2 && r2.reusedExistingRefund).toBe(true);
    expect(await prisma.refund.count({ where: { orderId: res.order.id } })).toBe(1);

    // Após reembolso, estoque vendável NÃO aumenta automaticamente
    let vAfterRefund = await prisma.productVariant.findUnique({ where: { id: variant.id } });
    expect(vAfterRefund?.stockAvailable).toBe(2);

    // Somente ao registrar devolução física conferida o item volta ao estoque vendável
    await processPhysicalReturnRestock({
      cancellationRequestId: cancelReq.id,
      adminUserId,
      adminRole: UserRole.ADMIN,
      action: "RESTOCKED",
      notes: "Peça recebida lacrada",
    });

    vAfterRefund = await prisma.productVariant.findUnique({ where: { id: variant.id } });
    expect(vAfterRefund?.stockAvailable).toBe(3);
  });

  it("18. Falha no envio de e-mail não perde a compra aprovada", async () => {
    setEmailTransportForTests({
      providerName: "failing_test_smtp",
      async deliver() {
        throw new Error("SMTP timeout simulado");
      },
    });

    const ev = await createTestEvent(5, 5, 3000);
    const res = await createTicketOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      eventId: ev.id,
      items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 1 }],
    });

    await sendSignedHomologWebhook({
      providerPaymentId: res.paymentAttempt.providerPaymentId!,
      orderId: res.order.id,
      amountCents: 3000,
      status: PaymentAttemptStatus.APPROVED,
    });

    const order = await prisma.order.findUnique({
      where: { id: res.order.id },
      include: { tickets: true, emailLogs: true },
    });
    expect(order?.status).toBe(OrderStatus.PAID);
    expect(order?.tickets).toHaveLength(1);
    expect(order?.emailLogs[0].status).toBe(EmailStatus.FAILED);
  });

  it("19 & 20. Entrega fora de Araxá é bloqueada e ajuste manual de estoque registra motivo/responsável sem ficar negativo", async () => {
    const product = await createTestProduct(2, 5000);
    const variant = product.variants[0];

    await expect(
      createProductOrder({
        authenticatedUserId: buyerAId,
        buyerName: "Comprador A",
        buyerEmail: "compa@teste.local",
        buyerPhone: "34999990000",
        items: [{ variantId: variant.id, quantity: 1 }],
        delivery: {
          recipientName: "Comprador A",
          recipientPhone: "34999990000",
          street: "Av. Leopoldino de Oliveira",
          number: "500",
          neighborhood: "Centro",
          city: "Uberaba",
          state: "MG",
          zipCode: "38010-000",
        },
      })
    ).rejects.toThrowError(/somente dentro de Araxá/);

    // Ajuste que deixaria negativo é bloqueado
    await expect(
      adjustVariantStockManual({
        variantId: variant.id,
        deltaAvailable: -5,
        reason: "Tentativa inválida",
        actorUserId: adminUserId,
        actorRole: UserRole.ADMIN,
      })
    ).rejects.toThrowError(CatalogDomainError);

    const adjusted = await adjustVariantStockManual({
      variantId: variant.id,
      deltaAvailable: 4,
      reason: "Reposição de estoque físico conferida",
      actorUserId: adminUserId,
      actorRole: UserRole.ADMIN,
    });
    expect(adjusted.stockAvailable).toBe(6);

    const mov = await prisma.inventoryMovement.findFirst({
      where: { variantId: variant.id, type: "MANUAL_ADJUSTMENT" },
    });
    expect(mov?.actorUserId).toBe(adminUserId);
    expect(mov?.reason).toContain("Reposição");
  });

  it("15 & 16 (Sessão e Autorização). Valida sessões e bloqueia operador sem atribuição na portaria", async () => {
    const { jwt } = await createSessionRecord({ userId: buyerAId, role: UserRole.BUYER });
    const resolved = await resolveUserFromJwt(jwt);
    expect(resolved?.id).toBe(buyerAId);
    expect(resolved?.role).toBe(UserRole.BUYER);

    const ev = await createTestEvent(5, 5, 3000);
    const otherDoor = await prisma.user.create({
      data: { name: "Outro Operador", email: "outro-door@teste.local", role: UserRole.DOORKEEPER },
    });

    await expect(
      checkInTicketAtomic({
        eventId: ev.id,
        scannedValue: "DL-AAAA-BBBB",
        operatorUserId: otherDoor.id,
        operatorRole: UserRole.DOORKEEPER,
      })
    ).rejects.toThrowError(TicketDomainError);
  });

  it("21. Regressão Segurança: impede atribuição de senha via /api/auth/register a conta existente sem senha (checkout prévio)", async () => {
    const ev = await createTestEvent(5, 5, 4000);
    // Compra como visitante sem senha cria usuário com passwordHash = null
    await createTicketOrder({
      buyerName: "Visitante Original",
      buyerEmail: "vitima-sem-senha@teste.local",
      eventId: ev.id,
      items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 1 }],
    });

    const userBefore = await prisma.user.findUnique({
      where: { email: "vitima-sem-senha@teste.local" },
    });
    expect(userBefore?.passwordHash).toBeNull();

    const req = new Request("http://127.0.0.1:3105/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-real-ip": "10.0.0.99" },
      body: JSON.stringify({
        name: "Atacante",
        email: "vitima-sem-senha@teste.local",
        password: "SenhaInvasora123!",
        acceptPrivacy: true,
      }),
    });
    const res = await registerRoute(req);
    expect(res.status).toBe(409);

    const userAfter = await prisma.user.findUnique({
      where: { email: "vitima-sem-senha@teste.local" },
    });
    expect(userAfter?.passwordHash).toBeNull();
    expect(userAfter?.name).toBe("Visitante Original");
  });

  it("22. Regressão Pagamento: status ERROR com reserva ativa NÃO aprova pedido; exige APPROVED explícito", async () => {
    const ev = await createTestEvent(5, 5, 4500);
    const lot = ev.ticketLots[0];
    const orderRes = await createTicketOrder({
      authenticatedUserId: buyerAId,
      buyerName: "Comprador A",
      buyerEmail: "compa@teste.local",
      eventId: ev.id,
      items: [{ ticketLotId: lot.id, quantity: 1 }],
    });

    const resError = await sendSignedHomologWebhook({
      providerPaymentId: orderRes.paymentAttempt.providerPaymentId!,
      orderId: orderRes.order.id,
      amountCents: 4500,
      status: PaymentAttemptStatus.ERROR,
      eventId: "evt-status-error-1",
    });
    expect(resError.status).toBe("PROCESSED");
    if ("reconciliationResult" in resError) {
      expect(resError.reconciliationResult?.note).toBe("PAYMENT_ERROR_NOT_APPROVED");
    }

    const orderAfterErr = await prisma.order.findUnique({
      where: { id: orderRes.order.id },
      include: { tickets: true, reservations: true },
    });
    expect(orderAfterErr?.status).toBe(OrderStatus.PENDING_PAYMENT);
    expect(orderAfterErr?.tickets).toHaveLength(0);
    expect(orderAfterErr?.reservations[0].status).toBe("ACTIVE");

    const lotAfterErr = await prisma.ticketLot.findUnique({ where: { id: lot.id } });
    expect(lotAfterErr?.quantityReserved).toBe(1);
    expect(lotAfterErr?.quantitySold).toBe(0);

    // Somente status APPROVED explícito libera o pedido e gera o ingresso
    await sendSignedHomologWebhook({
      providerPaymentId: orderRes.paymentAttempt.providerPaymentId!,
      orderId: orderRes.order.id,
      amountCents: 4500,
      status: PaymentAttemptStatus.APPROVED,
      eventId: "evt-status-approved-after-error",
    });

    const orderApproved = await prisma.order.findUnique({
      where: { id: orderRes.order.id },
      include: { tickets: true },
    });
    expect(orderApproved?.status).toBe(OrderStatus.PAID);
    expect(orderApproved?.tickets).toHaveLength(1);
  });

  it("23. Regressão Timeout Pix: cobrança criada no provedor seguida de timeout reutiliza mesma idempotencyKey sem gerar operação duplicada", async () => {
    const ev = await createTestEvent(5, 5, 5000);
    const providerCharges: Array<{ idempotencyKey: string; providerPaymentId: string; orderId: string }> = [];
    let shouldTimeoutOnce = true;

    const flakyTimeoutGateway: PixPaymentGateway = {
      provider: PaymentProvider.HOMOLOGATION_MOCK,
      async createPixPayment(input) {
        const existing = providerCharges.find((c) => c.idempotencyKey === input.idempotencyKey);
        if (!existing) {
          providerCharges.push({
            idempotencyKey: input.idempotencyKey,
            providerPaymentId: "HOMOLOG-TIMEOUT-REC-1",
            orderId: input.orderId,
          });
        }
        if (shouldTimeoutOnce) {
          shouldTimeoutOnce = false;
          throw new PixGatewayAmbiguousError("Timeout simulado após provedor criar cobrança");
        }
        return {
          provider: PaymentProvider.HOMOLOGATION_MOCK,
          providerPaymentId: "HOMOLOG-TIMEOUT-REC-1",
          receivingAccountId: "HOMOLOG_ACCOUNT",
          status: PaymentAttemptStatus.PENDING,
          rawStatusDetail: "pending_recovered",
          pixQrCode: "000201PIX_RECUPERADO_IDEMPOTENTE",
          pixQrCodeBase64: "iVBORw0KGgo=",
          pixTicketUrl: null,
          expiresAt: input.expiresAt,
        };
      },
      async findPaymentByExternalReference(orderId) {
        const found = providerCharges.find((c) => c.orderId === orderId);
        if (!found) return null;
        return {
          provider: PaymentProvider.HOMOLOGATION_MOCK,
          providerPaymentId: found.providerPaymentId,
          receivingAccountId: "HOMOLOG_ACCOUNT",
          status: PaymentAttemptStatus.PENDING,
          rawStatusDetail: "pending_recovered_via_search",
          pixQrCode: "000201PIX_RECUPERADO_VIA_SEARCH",
          pixQrCodeBase64: "iVBORw0KGgo=",
          pixTicketUrl: null,
          expiresAt: new Date(Date.now() + 600_000),
        };
      },
      async fetchPayment({ providerPaymentId }) {
        return {
          provider: PaymentProvider.HOMOLOGATION_MOCK,
          providerPaymentId: providerPaymentId!,
          receivingAccountId: "HOMOLOG_ACCOUNT",
          externalReference: providerCharges[0]?.orderId ?? null,
          currency: "BRL",
          amountCents: 5000,
          status: PaymentAttemptStatus.ERROR,
          rawStatusDetail: "provider_error_test",
        };
      },
      async createRefund() {
        return { providerRefundId: "REF-1", status: "APPROVED", rawResponse: {} };
      },
    };

    setCustomPixGatewayForTests(flakyTimeoutGateway);

    // 1. createTicketOrder chama createOrReusePixPaymentForOrder, provedor cria cobrança e dá timeout
    await expect(
      createTicketOrder({
        authenticatedUserId: buyerAId,
        buyerName: "Comprador Timeout",
        buyerEmail: "compa@teste.local",
        eventId: ev.id,
        items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 1 }],
      })
    ).rejects.toThrowError(/Não foi possível gerar o Pix agora/);

    expect(providerCharges).toHaveLength(1);

    const pendingOrder = await prisma.order.findFirstOrThrow({
      where: { userId: buyerAId },
      include: { paymentAttempts: true, reservations: true },
    });
    expect(pendingOrder.status).toBe(OrderStatus.PENDING_PAYMENT);
    expect(pendingOrder.reservations[0].status).toBe("ACTIVE");
    expect(pendingOrder.paymentAttempts).toHaveLength(1);
    const firstAttemptId = pendingOrder.paymentAttempts[0].id;
    const firstKey = pendingOrder.paymentAttempts[0].idempotencyKey;
    expect(pendingOrder.paymentAttempts[0].status).toBe(PaymentAttemptStatus.ERROR);
    expect(pendingOrder.paymentAttempts[0].rawStatusDetail).toContain("AMBIGUOUS_TIMEOUT:");

    // 2. Webhook com status ERROR antes da recuperação mantém reserva ativa e não aprova o pedido
    await applyVerifiedPaymentUpdate({
      provider: PaymentProvider.HOMOLOGATION_MOCK,
      providerPaymentId: "HOMOLOG-TIMEOUT-REC-1",
      receivingAccountId: "HOMOLOG_ACCOUNT",
      externalReference: pendingOrder.id,
      currency: "BRL",
      amountCents: 5000,
      status: PaymentAttemptStatus.ERROR,
      rawStatusDetail: "error_during_active_reservation",
    });

    const stillPending = await prisma.order.findUniqueOrThrow({ where: { id: pendingOrder.id } });
    expect(stillPending.status).toBe(OrderStatus.PENDING_PAYMENT);

    // 3. Retentativa de criação do Pix reutiliza MESMO registro e MESMA idempotencyKey sem criar 2ª operação no provedor
    const recovered = await createOrReusePixPaymentForOrder(pendingOrder.id);
    expect(recovered.id).toBe(firstAttemptId);
    expect(recovered.idempotencyKey).toBe(firstKey);
    expect(recovered.providerPaymentId).toBe("HOMOLOG-TIMEOUT-REC-1");
    expect(recovered.pixQrCode).toContain("PIX_RECUPERADO");
    expect(providerCharges).toHaveLength(1);
    expect(await prisma.paymentAttempt.count({ where: { orderId: pendingOrder.id } })).toBe(1);

    // 4. Cenário sem busca externa (replay apenas por X-Idempotency-Key): garante mesma idempotencyKey sem gerar v2
    const ev2 = await createTestEvent(5, 5, 5000);
    const replayCharges: string[] = [];
    let failFirst = true;
    setCustomPixGatewayForTests({
      provider: PaymentProvider.HOMOLOGATION_MOCK,
      async createPixPayment(input) {
        replayCharges.push(input.idempotencyKey);
        if (failFirst) {
          failFirst = false;
          throw new PixGatewayAmbiguousError("Timeout antes da resposta");
        }
        return {
          provider: PaymentProvider.HOMOLOGATION_MOCK,
          providerPaymentId: "HOMOLOG-REPLAY-1",
          receivingAccountId: "HOMOLOG_ACCOUNT",
          status: PaymentAttemptStatus.PENDING,
          rawStatusDetail: "pending_replayed",
          pixQrCode: "000201PIX_REPLAY_EXATO",
          pixQrCodeBase64: "iVBORw0KGgo=",
          pixTicketUrl: null,
          expiresAt: input.expiresAt,
        };
      },
      async fetchPayment({ providerPaymentId }) {
        return {
          provider: PaymentProvider.HOMOLOGATION_MOCK,
          providerPaymentId: providerPaymentId!,
          receivingAccountId: "HOMOLOG_ACCOUNT",
          externalReference: null,
          currency: "BRL",
          amountCents: 5000,
          status: PaymentAttemptStatus.PENDING,
          rawStatusDetail: null,
        };
      },
      async createRefund() {
        return { providerRefundId: "REF-2", status: "APPROVED", rawResponse: {} };
      },
    });

    await expect(
      createTicketOrder({
        authenticatedUserId: buyerBId,
        buyerName: "Comprador Replay",
        buyerEmail: "compb@teste.local",
        eventId: ev2.id,
        items: [{ ticketLotId: ev2.ticketLots[0].id, quantity: 1 }],
      })
    ).rejects.toThrowError(/Não foi possível gerar o Pix agora/);

    const replayOrder = await prisma.order.findFirstOrThrow({ where: { userId: buyerBId } });
    const recoveredByReplay = await createOrReusePixPaymentForOrder(replayOrder.id);
    expect(recoveredByReplay.pixQrCode).toBe("000201PIX_REPLAY_EXATO");
    expect(replayCharges).toHaveLength(2);
    expect(replayCharges[0]).toBe(replayCharges[1]);
    expect(await prisma.paymentAttempt.count({ where: { orderId: replayOrder.id } })).toBe(1);
  });
});
