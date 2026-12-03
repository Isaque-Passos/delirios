import { z } from "zod";
import { UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const patchVariantSchema = z.object({
  sku: z.string().trim().min(3).max(60).optional(),
  label: z.string().trim().min(1).max(80).optional(),
  size: z.string().trim().max(30).optional().nullable(),
  color: z.string().trim().max(40).optional().nullable(),
  priceCents: z.number().int().min(1).max(5_000_000).optional(),
  active: z.boolean().optional(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id } = await context.params;
    const body = await parseJsonBody(request, patchVariantSchema);

    const existing = await prisma.productVariant.findUnique({ where: { id } });
    if (!existing) return jsonError("Variante não encontrada.", 404);

    const normalizedSku = body.sku ? body.sku.toUpperCase() : undefined;
    if (normalizedSku && normalizedSku !== existing.sku) {
      const collision = await prisma.productVariant.findUnique({
        where: { sku: normalizedSku },
      });
      if (collision) {
        return jsonError("Já existe outra variante cadastrada com este SKU.", 409);
      }
    }

    const updated = await prisma.productVariant.update({
      where: { id },
      data: {
        sku: normalizedSku,
        label: body.label,
        size: body.size,
        color: body.color,
        priceCents: body.priceCents,
        active: body.active,
      },
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorRole: admin.role,
      action: "ADMIN_VARIANT_UPDATED",
      entityType: "ProductVariant",
      entityId: updated.id,
      summary: `Variante ${updated.sku} (${updated.label}) atualizada — preço: ${updated.priceCents} centavos`,
    });

    return jsonOk({ variant: updated });
  } catch (err) {
    return handleRouteError(err);
  }
}
