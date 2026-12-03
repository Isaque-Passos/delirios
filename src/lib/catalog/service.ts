import { InventoryMovementType, ProductStatus, UserRole } from "@prisma/client";
import { lockProductVariantRows, prisma } from "@/lib/db/prisma";
import { recordAuditLog } from "@/lib/audit/audit";

export class CatalogDomainError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/**
 * Ajuste manual de estoque integrado feito por administrador, sempre com motivo e responsável,
 * garantindo que stockAvailable nunca fique negativo.
 */
export async function adjustVariantStockManual(params: {
  variantId: string;
  deltaAvailable: number;
  reason: string;
  actorUserId: string;
  actorRole: UserRole;
  movementType?: InventoryMovementType;
}) {
  if (!Number.isInteger(params.deltaAvailable) || params.deltaAvailable === 0) {
    throw new CatalogDomainError("Informe um ajuste inteiro diferente de zero.", 400);
  }
  const reason = params.reason.trim();
  if (reason.length < 3) {
    throw new CatalogDomainError("Informe o motivo do ajuste de estoque.", 400);
  }

  return prisma.$transaction(async (tx) => {
    await lockProductVariantRows(tx, [params.variantId]);

    const variant = await tx.productVariant.findUnique({
      where: { id: params.variantId },
      include: { product: { include: { variants: true } } },
    });

    if (!variant) {
      throw new CatalogDomainError("Variante não encontrada.", 404);
    }

    const nextAvailable = variant.stockAvailable + params.deltaAvailable;
    if (nextAvailable < 0) {
      throw new CatalogDomainError(
        `Ajuste bloqueado: estoque disponível não pode ficar negativo (atual: ${variant.stockAvailable}).`,
        409
      );
    }

    const updated = await tx.productVariant.update({
      where: { id: variant.id },
      data: { stockAvailable: nextAvailable },
    });

    await tx.inventoryMovement.create({
      data: {
        variantId: variant.id,
        actorUserId: params.actorUserId,
        type: params.movementType ?? InventoryMovementType.MANUAL_ADJUSTMENT,
        quantityDeltaAvailable: params.deltaAvailable,
        quantityDeltaReserved: 0,
        reason,
      },
    });

    // Atualiza status automático esgotado/ativo se produto não estiver rascunho/inativo
    if (!variant.product.isConcept && variant.product.status !== ProductStatus.DRAFT && variant.product.status !== ProductStatus.INACTIVE) {
      const otherAvailable = variant.product.variants
        .filter((v) => v.id !== variant.id && v.active)
        .reduce((sum, v) => sum + v.stockAvailable, 0);
      const totalAvailable = otherAvailable + (variant.active ? nextAvailable : 0);
      const nextStatus = totalAvailable > 0 ? ProductStatus.ACTIVE : ProductStatus.OUT_OF_STOCK;
      if (variant.product.status !== nextStatus) {
        await tx.product.update({
          where: { id: variant.productId },
          data: { status: nextStatus },
        });
      }
    }

    await recordAuditLog(
      {
        actorUserId: params.actorUserId,
        actorRole: params.actorRole,
        action: "INVENTORY_MANUAL_ADJUSTMENT",
        entityType: "ProductVariant",
        entityId: variant.id,
        summary: `Ajuste de estoque (${params.deltaAvailable > 0 ? "+" : ""}${params.deltaAvailable}) em ${variant.sku}: ${reason}`,
        metadata: { previousAvailable: variant.stockAvailable, nextAvailable },
      },
      tx
    );

    return updated;
  });
}
