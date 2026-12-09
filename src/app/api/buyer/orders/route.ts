import { prisma } from "@/lib/db/prisma";
import { requireSessionUser } from "@/lib/auth/session";
import { releaseExpiredReservationsThrottled } from "@/lib/payments/service";
import { generateTicketQrDataUrl } from "@/lib/tickets/service";
import { handleRouteError, jsonOk } from "@/lib/http/api-utils";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireSessionUser();
    await releaseExpiredReservationsThrottled();

    const orders = await prisma.order.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: "desc" },
      include: {
        event: { select: { id: true, slug: true, title: true, startsAt: true, venueName: true } },
        items: true,
        paymentAttempts: { orderBy: { createdAt: "desc" }, take: 1 },
        tickets: {
          orderBy: { createdAt: "asc" },
          include: { ticketLot: { select: { name: true } } },
        },
        delivery: true,
        cancellations: { orderBy: { createdAt: "desc" } },
        refunds: { orderBy: { createdAt: "desc" } },
      },
    });

    const enriched = await Promise.all(
      orders.map(async (order) => ({
        ...order,
        buyerAccessTokenHash: undefined,
        tickets: await Promise.all(
          order.tickets.map(async (t) => ({
            id: t.id,
            code: t.code,
            status: t.status,
            holderName: t.holderName,
            lotName: t.ticketLot.name,
            usedAt: t.usedAt,
            qrDataUrl: await generateTicketQrDataUrl(t.qrSecretToken),
          }))
        ),
      }))
    );

    const supportTickets = await prisma.supportTicket.findMany({
      where: { userId: user.id },
      orderBy: { updatedAt: "desc" },
      include: {
        messages: { orderBy: { createdAt: "asc" } },
        order: { select: { id: true, code: true } },
      },
    });

    return jsonOk({ orders: enriched, supportTickets });
  } catch (err) {
    return handleRouteError(err);
  }
}
