import { z } from "zod";
import { requireSessionUser } from "@/lib/auth/session";
import { createCancellationRequest } from "@/lib/cancellations/service";
import { handleRouteError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const cancellationSchema = z.object({
  orderId: z.string().min(1),
  reason: z.string().trim().min(5, "Descreva o motivo do cancelamento.").max(600),
});

export async function POST(request: Request) {
  try {
    const user = await requireSessionUser();
    const body = await parseJsonBody(request, cancellationSchema);

    const cancellation = await createCancellationRequest({
      orderId: body.orderId,
      userId: user.id,
      reason: body.reason,
    });

    return jsonOk({ cancellation }, 201);
  } catch (err) {
    return handleRouteError(err);
  }
}
