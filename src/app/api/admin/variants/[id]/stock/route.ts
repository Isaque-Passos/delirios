import { z } from "zod";
import { UserRole } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { adjustVariantStockManual } from "@/lib/catalog/service";
import { handleRouteError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const stockAdjustSchema = z.object({
  deltaAvailable: z.number().int().refine((n) => n !== 0, "Delta não pode ser zero."),
  reason: z.string().trim().min(3, "Informe o motivo do ajuste.").max(250),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id: variantId } = await context.params;
    const body = await parseJsonBody(request, stockAdjustSchema);

    const variant = await adjustVariantStockManual({
      variantId,
      deltaAvailable: body.deltaAvailable,
      reason: body.reason,
      actorUserId: admin.id,
      actorRole: admin.role,
    });

    return jsonOk({ variant });
  } catch (err) {
    return handleRouteError(err);
  }
}
