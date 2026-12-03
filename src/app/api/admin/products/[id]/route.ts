import { z } from "zod";
import { ProductStatus, UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const patchProductSchema = z.object({
  name: z.string().trim().min(2).max(140).optional(),
  description: z.string().trim().min(5).max(3000).optional(),
  images: z.array(z.string().trim().min(1)).optional(),
  basePriceCents: z.number().int().min(0).max(5_000_000).nullable().optional(),
  syncVariantsPrice: z.boolean().optional(),
  status: z.nativeEnum(ProductStatus).optional(),
  isConcept: z.boolean().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id } = await context.params;
    const body = await parseJsonBody(request, patchProductSchema);

    const existing = await prisma.product.findUnique({ where: { id } });
    if (!existing) return jsonError("Produto não encontrado.", 404);

    const nextIsConcept = body.isConcept ?? existing.isConcept;
    const updated = await prisma.$transaction(async (tx) => {
      const p = await tx.product.update({
        where: { id },
        data: {
          name: body.name,
          description: body.description,
          imagesJson: body.images,
          basePriceCents: body.basePriceCents,
          isConcept: nextIsConcept,
          status: nextIsConcept ? ProductStatus.DRAFT : body.status,
        },
      });

      if (body.syncVariantsPrice && body.basePriceCents !== null && body.basePriceCents !== undefined) {
        await tx.productVariant.updateMany({
          where: { productId: id },
          data: { priceCents: body.basePriceCents },
        });
      }

      return p;
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorRole: admin.role,
      action: "ADMIN_PRODUCT_UPDATED",
      entityType: "Product",
      entityId: updated.id,
      summary: `Produto atualizado: ${updated.name} (${updated.status})`,
    });

    return jsonOk({ product: updated });
  } catch (err) {
    return handleRouteError(err);
  }
}
