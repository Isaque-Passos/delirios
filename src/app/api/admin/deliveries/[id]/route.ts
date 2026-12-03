import { z } from "zod";
import { DeliveryStatus, UserRole } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { updateDeliveryStatus } from "@/lib/deliveries/service";
import { handleRouteError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const deliveryPatchSchema = z.object({
  status: z.nativeEnum(DeliveryStatus),
  notes: z.string().trim().max(240).optional().nullable(),
});

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id } = await context.params;
    const body = await parseJsonBody(request, deliveryPatchSchema);

    const delivery = await updateDeliveryStatus({
      deliveryId: id,
      nextStatus: body.status,
      adminUserId: admin.id,
      adminRole: admin.role,
      notes: body.notes,
    });

    return jsonOk({ delivery });
  } catch (err) {
    return handleRouteError(err);
  }
}
