import { DeliveryStatus, UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { recordAuditLog } from "@/lib/audit/audit";

export class DeliveryDomainError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export async function updateDeliveryStatus(params: {
  deliveryId: string;
  nextStatus: DeliveryStatus;
  adminUserId: string;
  adminRole: UserRole;
  notes?: string | null;
}) {
  if (params.adminRole !== UserRole.ADMIN) {
    throw new DeliveryDomainError("Apenas administradores podem atualizar entregas.", 403);
  }

  const existing = await prisma.delivery.findUnique({
    where: { id: params.deliveryId },
    include: { order: { select: { id: true, code: true } } },
  });

  if (!existing) {
    throw new DeliveryDomainError("Entrega não encontrada.", 404);
  }

  const now = new Date();
  const updated = await prisma.delivery.update({
    where: { id: existing.id },
    data: {
      status: params.nextStatus,
      updatedByUserId: params.adminUserId,
      notes: params.notes !== undefined ? params.notes?.trim() || null : existing.notes,
      dispatchedAt:
        params.nextStatus === DeliveryStatus.OUT_FOR_DELIVERY && !existing.dispatchedAt
          ? now
          : existing.dispatchedAt,
      deliveredAt:
        params.nextStatus === DeliveryStatus.DELIVERED && !existing.deliveredAt
          ? now
          : existing.deliveredAt,
    },
  });

  await recordAuditLog({
    actorUserId: params.adminUserId,
    actorRole: params.adminRole,
    action: "DELIVERY_STATUS_UPDATED",
    entityType: "Delivery",
    entityId: updated.id,
    summary: `Entrega do pedido ${existing.order.code} alterada para ${params.nextStatus}`,
  });

  return updated;
}
