import { EventStatus } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { releaseExpiredReservationsThrottled } from "@/lib/payments/service";
import { handleRouteError, jsonOk } from "@/lib/http/api-utils";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await releaseExpiredReservationsThrottled();
    const events = await prisma.event.findMany({
      where: { status: { in: [EventStatus.PUBLISHED, EventStatus.DRAFT, EventStatus.CLOSED] } },
      orderBy: [{ status: "asc" }, { startsAt: "asc" }, { createdAt: "desc" }],
      include: {
        ticketLots: {
          where: { active: true },
          orderBy: { sortOrder: "asc" },
        },
      },
    });

    const formatted = events.map((ev) => {
      const totalOccupied = ev.ticketLots.reduce(
        (sum, l) => sum + l.quantityReserved + l.quantitySold,
        0
      );
      const remainingEventCapacity = Math.max(0, ev.totalCapacity - totalOccupied);
      return {
        id: ev.id,
        slug: ev.slug,
        title: ev.title,
        description: ev.description,
        imageUrl: ev.imageUrl,
        venueName: ev.venueName,
        venueAddress: ev.venueAddress,
        city: ev.city,
        startsAt: ev.startsAt,
        endsAt: ev.endsAt,
        totalCapacity: ev.totalCapacity,
        remainingCapacity: remainingEventCapacity,
        rulesText: ev.rulesText,
        status: ev.status,
        salesOpen: ev.salesOpen,
        isSample: ev.isSample,
        ticketLots: ev.ticketLots.map((lot) => ({
          id: lot.id,
          name: lot.name,
          priceCents: lot.priceCents,
          maxPerOrder: lot.maxPerOrder,
          salesStartAt: lot.salesStartAt,
          salesEndAt: lot.salesEndAt,
          available: Math.min(
            remainingEventCapacity,
            Math.max(0, lot.quantityTotal - lot.quantityReserved - lot.quantitySold)
          ),
        })),
      };
    });

    return jsonOk({ events: formatted });
  } catch (err) {
    return handleRouteError(err);
  }
}
