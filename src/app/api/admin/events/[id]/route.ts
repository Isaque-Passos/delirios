import { z } from "zod";
import { EventStatus, UserRole } from "@prisma/client";
import { lockEventRow, prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const patchEventSchema = z.object({
  title: z.string().trim().min(3).max(140).optional(),
  description: z.string().trim().min(10).max(3000).optional(),
  imageUrl: z.string().trim().max(300).optional().nullable(),
  venueName: z.string().trim().max(160).optional().nullable(),
  venueAddress: z.string().trim().max(240).optional().nullable(),
  startsAt: z.string().datetime().optional().nullable(),
  endsAt: z.string().datetime().optional().nullable(),
  totalCapacity: z.number().int().min(0).max(50000).optional(),
  rulesText: z.string().trim().max(3000).optional(),
  status: z.nativeEnum(EventStatus).optional(),
  salesOpen: z.boolean().optional(),
});

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id } = await context.params;
    return await prisma.$transaction(async (tx) => {
      await lockEventRow(tx, id);
      const event = await tx.event.findUnique({
        where: { id },
        select: {
          title: true,
          _count: { select: { orders: true, tickets: true, checkinLogs: true } },
          ticketLots: {
            where: { OR: [
              { quantityReserved: { gt: 0 } }, { quantitySold: { gt: 0 } },
              { orderItems: { some: {} } }, { reservations: { some: {} } },
            ] },
            select: { id: true },
            take: 1,
          },
        },
      });
      if (!event) return jsonError("Evento não encontrado.", 404);
      if (event.ticketLots.length || Object.values(event._count).some(Boolean)) {
        return jsonError("Este evento tem pedidos, reservas, ingressos ou registros de entrada. Para interromper as vendas, pause o evento.", 409);
      }
      await tx.event.delete({ where: { id } });
      await recordAuditLog({
        actorUserId: admin.id,
        actorRole: admin.role,
        action: "ADMIN_EVENT_DELETED",
        entityType: "Event",
        entityId: id,
        summary: `Evento apagado: ${event.title}`,
      }, tx);
      return jsonOk({ deleted: true });
    });
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id } = await context.params;
    const body = await parseJsonBody(request, patchEventSchema);

    const existing = await prisma.event.findUnique({
      where: { id },
      include: { ticketLots: { select: { quantityReserved: true, quantitySold: true } } },
    });
    if (!existing) return jsonError("Evento não encontrado.", 404);

    const minOccupied = existing.ticketLots.reduce(
      (sum, l) => sum + l.quantityReserved + l.quantitySold,
      0
    );
    if (body.totalCapacity !== undefined && body.totalCapacity < minOccupied) {
      return jsonError(
        `Capacidade total não pode ser menor que os ingressos já vendidos/reservados (${minOccupied}).`,
        409
      );
    }

    const nextStatus = body.status ?? existing.status;
    const updated = await prisma.event.update({
      where: { id },
      data: {
        ...body,
        startsAt:
          body.startsAt === undefined
            ? existing.startsAt
            : body.startsAt
            ? new Date(body.startsAt)
            : null,
        endsAt:
          body.endsAt === undefined
            ? existing.endsAt
            : body.endsAt
            ? new Date(body.endsAt)
            : null,
        salesOpen:
          nextStatus === EventStatus.PUBLISHED
            ? body.salesOpen ?? existing.salesOpen
            : false,
      },
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorRole: admin.role,
      action: "ADMIN_EVENT_UPDATED",
      entityType: "Event",
      entityId: updated.id,
      summary: `Evento atualizado: ${updated.title} (${updated.status}, vendas=${updated.salesOpen})`,
    });

    return jsonOk({ event: updated });
  } catch (err) {
    return handleRouteError(err);
  }
}
