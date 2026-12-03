import { z } from "zod";
import { UserRole } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { processPhysicalReturnRestock } from "@/lib/cancellations/service";
import { handleRouteError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const returnSchema = z.object({
  action: z.enum(["RECEIVED", "RESTOCKED", "DISCARDED"]),
  notes: z.string().trim().min(3, "Informe a observação da conferência física.").max(400),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id } = await context.params;
    const body = await parseJsonBody(request, returnSchema);

    const updated = await processPhysicalReturnRestock({
      cancellationRequestId: id,
      adminUserId: admin.id,
      adminRole: admin.role,
      action: body.action,
      notes: body.notes,
    });

    return jsonOk({ cancellation: updated });
  } catch (err) {
    return handleRouteError(err);
  }
}
