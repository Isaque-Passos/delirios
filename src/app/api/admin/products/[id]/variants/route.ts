import { z } from "zod";
import { InventoryMovementType, UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const variantSchema = z.object({
  sku: z.string().trim().min(3).max(60),
  label: z.string().trim().min(1).max(80),
  size: z.string().trim().max(30).optional().nullable(),
  color: z.string().trim().max(40).optional().nullable(),
  priceCents: z.number().int().min(1).max(5_000_000),
  stockAvailable: z.number().int().min(0).max(50000),
  active: z.boolean().default(true),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id: productId } = await context.params;
    const body = await parseJsonBody(request, variantSchema);

    const product = await prisma.product.findUnique({ where: { id: productId } });
    if (!product) return jsonError("Produto não encontrado.", 404);

    const variant = await prisma.$transaction(async (tx) => {
      const created = await tx.productVariant.create({
        data: {
          productId,
          sku: body.sku.toUpperCase(),
          label: body.label,
          size: body.size || null,
          color: body.color || null,
          priceCents: body.priceCents,
          stockAvailable: body.stockAvailable,
          stockReserved: 0,
          active: body.active,
        },
      });

      if (body.stockAvailable > 0) {
        await tx.inventoryMovement.create({
          data: {
            variantId: created.id,
            actorUserId: admin.id,
            type: InventoryMovementType.RESTOCK,
            quantityDeltaAvailable: body.stockAvailable,
            quantityDeltaReserved: 0,
            reason: `Carga inicial da variante ${created.sku}`,
          },
        });
      }

      return created;
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorRole: admin.role,
      action: "ADMIN_VARIANT_CREATED",
      entityType: "ProductVariant",
      entityId: variant.id,
      summary: `Variante ${variant.sku} (${variant.label}) criada para ${product.name}`,
    });

    return jsonOk({ variant }, 201);
  } catch (err) {
    return handleRouteError(err);
  }
}
