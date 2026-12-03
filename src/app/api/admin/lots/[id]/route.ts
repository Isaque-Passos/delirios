import { z } from "zod";
import { UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const patchLotSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  priceCents: z.number().int().min(0).max(5_000_000).optional(),
  quantityTotal: z.number().int().min(0).max(50000).optional(),
  maxPerOrder: z.number().int().min(1).max(20).optional(),
  salesStartAt: z.string().datetime().optional().nullable(),
  salesEndAt: z.string().datetime().optional().nullable(),
  active: z.boolean().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id } = await context.params;
    const body = await parseJsonBody(request, patchLotSchema);

    const lot = await prisma.ticketLot.findUnique({ where: { id } });
    if (!lot) return jsonError("Lote não encontrado.", 404);

    if (
      body.quantityTotal !== undefined &&
      body.quantityTotal < lot.quantityReserved + lot.quantitySold
    ) {
      return jsonError(
        `Quantidade total não pode ser menor que o já vendido/reservado (${lot.quantityReserved + lot.quantitySold}).`,
        409
      );
    }

    const updated = await prisma.ticketLot.update({
      where: { id },
      data: {
        name: body.name,
        priceCents: body.priceCents,
        quantityTotal: body.quantityTotal,
        maxPerOrder: body.maxPerOrder,
        active: body.active,
        ...(body.salesStartAt !== undefined
          ? { salesStartAt: body.salesStartAt ? new Date(body.salesStartAt) : null }
          : {}),
        ...(body.salesEndAt !== undefined
          ? { salesEndAt: body.salesEndAt ? new Date(body.salesEndAt) : null }
          : {}),
      },
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorRole: admin.role,
      action: "ADMIN_LOT_UPDATED",
      entityType: "TicketLot",
      entityId: updated.id,
      summary: `Lote "${updated.name}" atualizado`,
    });

    return jsonOk({ lot: updated });
  } catch (err) {
    return handleRouteError(err);
  }
}
