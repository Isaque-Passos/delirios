import { EventStatus, UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { handleRouteError, jsonOk } from "@/lib/http/api-utils";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireRole([UserRole.DOORKEEPER, UserRole.ADMIN]);

    const events =
      user.role === UserRole.ADMIN
        ? await prisma.event.findMany({
            where: { status: { in: [EventStatus.PUBLISHED, EventStatus.CLOSED] } },
            orderBy: { startsAt: "asc" },
            include: {
              _count: {
                select: {
                  tickets: true,
                },
              },
            },
          })
        : await prisma.event.findMany({
            where: {
              status: { in: [EventStatus.PUBLISHED, EventStatus.CLOSED] },
              doorkeepers: { some: { userId: user.id, active: true } },
            },
            orderBy: { startsAt: "asc" },
            include: {
              _count: {
                select: {
                  tickets: true,
                },
              },
            },
          });

    const withStats = await Promise.all(
      events.map(async (ev) => {
        const checkedInCount = await prisma.ticket.count({
          where: { eventId: ev.id, status: "USED" },
        });
        const validCount = await prisma.ticket.count({
          where: { eventId: ev.id, status: "VALID" },
        });
        const recentLogs = await prisma.ticketCheckinLog.findMany({
          where: { eventId: ev.id },
          orderBy: { createdAt: "desc" },
          take: 15,
          include: {
            operator: { select: { name: true } },
            ticket: { select: { code: true, holderName: true } },
          },
        });
        return {
          id: ev.id,
          slug: ev.slug,
          title: ev.title,
          startsAt: ev.startsAt,
          venueName: ev.venueName,
          checkedInCount,
          validCount,
          recentLogs,
        };
      })
    );

    return jsonOk({ events: withStats });
  } catch (err) {
    return handleRouteError(err);
  }
}
