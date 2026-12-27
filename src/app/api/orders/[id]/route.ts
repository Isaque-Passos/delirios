import { OrderStatus, ReservationStatus, UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import {
  getCurrentSessionUser,
  readOrderCapabilities,
  verifyOrderTokenMatchesHash,
} from "@/lib/auth/session";
import { refreshPendingPixPayment, releaseOrderReservationById } from "@/lib/payments/service";
import { generateTicketQrDataUrl } from "@/lib/tickets/service";
import { handleRouteError, jsonError, jsonOk } from "@/lib/http/api-utils";

export const dynamic = "force-dynamic";

function loadOrder(id: string) {
  return prisma.order.findUnique({
    where: { id },
    include: {
      event: {
        select: { id: true, slug: true, title: true, startsAt: true, venueName: true },
      },
      items: true,
      paymentAttempts: { orderBy: { createdAt: "desc" }, take: 3 },
      tickets: {
        orderBy: { createdAt: "asc" },
        include: { ticketLot: { select: { name: true } } },
      },
      delivery: true,
      cancellations: { orderBy: { createdAt: "desc" } },
      refunds: { orderBy: { createdAt: "desc" } },
    },
  });
}

async function canAccessOrder(order: { id: string; userId: string; buyerAccessTokenHash: string }) {
  const sessionUser = await getCurrentSessionUser();
  if (sessionUser) {
    if (sessionUser.role === UserRole.ADMIN || sessionUser.id === order.userId) {
      return { allowed: true as const, sessionUser };
    }
  }

  const caps = await readOrderCapabilities();
  const cap = caps.find((c) => c.orderId === order.id);
  if (cap && verifyOrderTokenMatchesHash(cap.rawToken, order.buyerAccessTokenHash)) {
    return { allowed: true as const, sessionUser };
  }

  return { allowed: false as const, sessionUser };
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;

    // Libera apenas a reserva DESTE pedido se já venceu, em vez de varrer todos os pedidos a cada consulta (polling de 4 s)
    const snapshot = await prisma.order.findUnique({
      where: { id },
      select: { status: true, reservationExpiresAt: true },
    });
    if (
      snapshot?.status === OrderStatus.PENDING_PAYMENT &&
      snapshot.reservationExpiresAt &&
      snapshot.reservationExpiresAt <= new Date()
    ) {
      await releaseOrderReservationById(id, ReservationStatus.EXPIRED, OrderStatus.EXPIRED);
    }

    let order = await loadOrder(id);
    if (!order) {
      return jsonError("Pedido não encontrado.", 404);
    }

    const access = await canAccessOrder(order);
    if (!access.allowed) {
      return jsonError("Você não tem permissão para consultar este pedido.", 403);
    }

    if (order.status === OrderStatus.PENDING_PAYMENT && (await refreshPendingPixPayment(order.id))) {
      order = (await loadOrder(id)) ?? order;
    }

    const ticketsWithQr = await Promise.all(
      order.tickets.map(async (ticket) => ({
        id: ticket.id,
        code: ticket.code,
        status: ticket.status,
        holderName: ticket.holderName,
        lotName: ticket.ticketLot.name,
        usedAt: ticket.usedAt,
        qrDataUrl: await generateTicketQrDataUrl(ticket.qrSecretToken),
      }))
    );

    const latestPayment = order.paymentAttempts[0] ?? null;

    return jsonOk({
      order: {
        id: order.id,
        code: order.code,
        orderType: order.orderType,
        status: order.status,
        buyerName: order.buyerNameSnapshot,
        buyerEmail: order.buyerEmailSnapshot,
        subtotalCents: order.subtotalCents,
        deliveryFeeCents: order.deliveryFeeCents,
        totalCents: order.totalCents,
        reservationExpiresAt: order.reservationExpiresAt,
        paidAt: order.paidAt,
        createdAt: order.createdAt,
        event: order.event,
        items: order.items,
        latestPayment: latestPayment
          ? {
              id: latestPayment.id,
              provider: latestPayment.provider,
              status: latestPayment.status,
              amountCents: latestPayment.amountCents,
              pixQrCode: latestPayment.pixQrCode,
              pixQrCodeBase64: latestPayment.pixQrCodeBase64,
              expiresAt: latestPayment.expiresAt,
              rawStatusDetail: latestPayment.rawStatusDetail,
            }
          : null,
        tickets: ticketsWithQr,
        delivery: order.delivery,
        cancellations: order.cancellations,
        refunds: order.refunds,
      },
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
