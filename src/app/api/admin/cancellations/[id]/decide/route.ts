import { z } from "zod";
import { UserRole } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { decideCancellationAndRefund } from "@/lib/cancellations/service";
import { handleRouteError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const decideSchema = z.object({
  decision: z.enum(["APPROVE_WITH_REFUND", "REJECT"]),
  adminDecisionNote: z.string().trim().min(3, "Informe a decisão administrativa.").max(500),
  allowUsedTicketOverride: z.boolean().optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const { id } = await context.params;
    const body = await parseJsonBody(request, decideSchema);

    const result = await decideCancellationAndRefund({
      cancellationRequestId: id,
      adminUserId: admin.id,
      adminRole: admin.role,
      decision: body.decision,
      adminDecisionNote: body.adminDecisionNote,
      allowUsedTicketOverride: body.allowUsedTicketOverride,
    });

    return jsonOk(result);
  } catch (err) {
    return handleRouteError(err);
  }
}
