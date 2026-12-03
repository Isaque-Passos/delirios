import { z } from "zod";
import { UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const lotSchema = z.object({
  name: z.string().trim().min(2, "Nome do lote obrigatório.").max(80),
  priceCents: z.number().int().min(0).max(5_000_000),
  quantityTotal: z.number().int().min(1).max(50000),
  maxPerOrder: z.number().int().min(1).max(20).default(4),
  salesStartAt: z.string().datetime().optional().nullable(),
  salesEndAt: z.string().datetime().optional().nullable(),
  active: z.boolean().default(true),
  sortOrder: z.number().int().min(0).default(0),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id: eventId } = await context.params;
    const body = await parseJsonBody(request, lotSchema);

    const event = await prisma.event.findUnique({ where: { id: eventId } });
    if (!event) return jsonError("Evento não encontrado.", 404);

    const lot = await prisma.ticketLot.create({
      data: {
        eventId,
        name: body.name,
        priceCents: body.priceCents,
        quantityTotal: body.quantityTotal,
        maxPerOrder: body.maxPerOrder,
        salesStartAt: body.salesStartAt ? new Date(body.salesStartAt) : null,
        salesEndAt: body.salesEndAt ? new Date(body.salesEndAt) : null,
        active: body.active,
        sortOrder: body.sortOrder,
      },
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorRole: admin.role,
      action: "ADMIN_LOT_CREATED",
      entityType: "TicketLot",
      entityId: lot.id,
      summary: `Lote "${lot.name}" criado no evento ${event.title}`,
    });

    return jsonOk({ lot }, 201);
  } catch (err) {
    return handleRouteError(err);
  }
}
