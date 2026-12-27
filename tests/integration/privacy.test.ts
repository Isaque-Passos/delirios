import { beforeEach, describe, expect, it, vi } from "vitest";
import { EventStatus, OrderStatus, UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { hashPassword } from "@/lib/auth/session";
import { createTicketOrder } from "@/lib/orders/service";
import {
  ANONYMIZED_NAME,
  anonymizeUserAccount,
  anonymizedEmailFor,
  exportUserData,
  getAccountDeletionBlockers,
  PrivacyDomainError,
} from "@/lib/privacy/data-subject";
import { POST as registerRoute } from "@/app/api/auth/register/route";
import { runBaseSeed } from "../../prisma/seed";

/** LGPD: exportação de dados, exclusão (anonimização) da conta e ciência da política no cadastro. */
describe("LGPD — direitos do titular (PostgreSQL real)", () => {
  async function reset() {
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
  }

  async function createEvent() {
    return prisma.event.create({
      data: {
        slug: `lgpd-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        title: "Festa LGPD",
        description: "Evento de teste",
        totalCapacity: 10,
        status: EventStatus.PUBLISHED,
        salesOpen: true,
        startsAt: new Date(Date.now() + 86_400_000),
        ticketLots: {
          create: { name: "Lote Único", priceCents: 3000, quantityTotal: 10, maxPerOrder: 5, active: true },
        },
      },
      include: { ticketLots: true },
    });
  }

  beforeEach(async () => {
    await reset();
  });

  it("bloqueia exclusão com pedido em aberto e ingresso futuro; libera depois do evento", async () => {
    const ev = await createEvent();
    await createTicketOrder({
      buyerName: "Titular Teste",
      buyerEmail: "titular@teste.local",
      buyerPhone: "34999990000",
      eventId: ev.id,
      items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 1 }],
    });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "titular@teste.local" } });

    const blockers = await getAccountDeletionBlockers(user.id);
    expect(blockers.some((b) => b.includes("aguardando pagamento"))).toBe(true);
    await expect(anonymizeUserAccount(user.id)).rejects.toBeInstanceOf(PrivacyDomainError);

    // Simula pedido pago com ingresso emitido para evento já realizado
    const order = await prisma.order.findFirstOrThrow({ where: { userId: user.id }, include: { items: true } });
    await prisma.order.update({ where: { id: order.id }, data: { status: OrderStatus.PAID, paidAt: new Date() } });
    await prisma.ticket.create({
      data: {
        orderId: order.id,
        orderItemId: order.items[0].id,
        eventId: ev.id,
        ticketLotId: ev.ticketLots[0].id,
        ownerUserId: user.id,
        holderName: "Titular Teste",
        holderEmail: "titular@teste.local",
        code: `LGPD-${Date.now()}`,
        qrSecretToken: `qr-${Date.now()}-${Math.random()}`,
      },
    });
    expect((await getAccountDeletionBlockers(user.id)).some((b) => b.includes("ingresso"))).toBe(true);

    await prisma.event.update({
      where: { id: ev.id },
      data: { startsAt: new Date(Date.now() - 3 * 86_400_000), endsAt: new Date(Date.now() - 2 * 86_400_000) },
    });
    expect(await getAccountDeletionBlockers(user.id)).toEqual([]);

    await prisma.session.create({
      data: { tokenHash: `t-${Date.now()}`, userId: user.id, expiresAt: new Date(Date.now() + 3600_000) },
    });

    await anonymizeUserAccount(user.id);

    const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(after.name).toBe(ANONYMIZED_NAME);
    expect(after.email).toBe(anonymizedEmailFor(user.id));
    expect(after.phone).toBeNull();
    expect(after.passwordHash).toBeNull();
    expect(after.active).toBe(false);
    expect(after.anonymizedAt).not.toBeNull();
    expect(await prisma.session.count({ where: { userId: user.id } })).toBe(0);

    const ticket = await prisma.ticket.findFirstOrThrow({ where: { ownerUserId: user.id } });
    expect(ticket.holderEmail).toBe(anonymizedEmailFor(user.id));
    const orderAfter = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(orderAfter.buyerPhoneSnapshot).toBeNull();
    expect.soft(orderAfter.buyerNameSnapshot).toBe(ANONYMIZED_NAME);
    expect.soft(orderAfter.buyerEmailSnapshot).toBe(anonymizedEmailFor(user.id));
    expect(orderAfter.totalCents).toBe(order.totalCents); // registro financeiro mantido

    const audit = await prisma.auditLog.findFirst({ where: { action: "LGPD_ACCOUNT_ANONYMIZED", entityId: user.id } });
    expect(audit).not.toBeNull();

    // Mesmo e-mail pode criar uma conta nova do zero
    expect(await prisma.user.findUnique({ where: { email: "titular@teste.local" } })).toBeNull();
    await expect(createTicketOrder({
      authenticatedUserId: user.id, buyerName: "Titular Teste", buyerEmail: "titular@teste.local",
      eventId: ev.id, items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 1 }],
    })).rejects.toMatchObject({ status: 401 });
  });

  it("revalida pedidos criados entre a consulta de pendências e a transação de exclusão", async () => {
    const ev = await createEvent();
    const user = await prisma.user.create({
      data: { name: "Comprador concorrente", email: "concorrente@teste.local", role: UserRole.BUYER },
    });
    const transact = prisma.$transaction.bind(prisma);
    const hook = vi.spyOn(prisma, "$transaction").mockImplementationOnce(async (callback: any) => {
      await createTicketOrder({
        authenticatedUserId: user.id,
        buyerName: user.name, buyerEmail: user.email, eventId: ev.id,
        items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 1 }],
      });
      return transact(callback);
    });
    try {
      await expect(anonymizeUserAccount(user.id)).rejects.toMatchObject({ status: 409 });
    } finally {
      hook.mockRestore();
    }
  });

  it("não permite que admin exclua a própria conta pelo fluxo do comprador", async () => {
    const admin = await prisma.user.create({
      data: { name: "Admin", email: "adm@teste.local", role: UserRole.ADMIN, passwordHash: await hashPassword("x".repeat(10)) },
    });
    await expect(anonymizeUserAccount(admin.id)).rejects.toMatchObject({ status: 403 });
  });

  it("exportação traz os dados do titular sem senha nem segredo do QR", async () => {
    const ev = await createEvent();
    await createTicketOrder({
      buyerName: "Exporta Teste",
      buyerEmail: "exporta@teste.local",
      eventId: ev.id,
      items: [{ ticketLotId: ev.ticketLots[0].id, quantity: 1 }],
    });
    const user = await prisma.user.findUniqueOrThrow({ where: { email: "exporta@teste.local" } });
    const data = await exportUserData(user.id);
    expect(data.conta.email).toBe("exporta@teste.local");
    expect(data.pedidos).toHaveLength(1);
    const text = JSON.stringify(data);
    expect(text).not.toContain("passwordHash");
    expect(text).not.toContain("qrSecretToken");
    expect(text).not.toContain("buyerAccessTokenHash");
  });

  it("cadastro exige ciência da Política de Privacidade", async () => {
    const req = new Request("http://127.0.0.1:3105/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-real-ip": "10.0.0.77" },
      body: JSON.stringify({ name: "Sem Aceite", email: "sem-aceite@teste.local", password: "SenhaForte123!" }),
    });
    const res = await registerRoute(req);
    expect(res.status).toBe(400);
    expect(await prisma.user.findUnique({ where: { email: "sem-aceite@teste.local" } })).toBeNull();
  });
});
