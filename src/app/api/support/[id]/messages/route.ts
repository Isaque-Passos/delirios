import { z } from "zod";
import { SupportStatus } from "@prisma/client";
import { requireSessionUser } from "@/lib/auth/session";
import { replySupportTicket } from "@/lib/support/service";
import { handleRouteError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const replySchema = z.object({
  body: z.string().trim().min(2, "Digite uma mensagem.").max(2000),
  nextStatus: z.nativeEnum(SupportStatus).optional(),
});

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireSessionUser();
    const { id } = await context.params;
    const body = await parseJsonBody(request, replySchema);

    const message = await replySupportTicket({
      supportTicketId: id,
      senderUserId: user.id,
      senderRole: user.role,
      body: body.body,
      nextStatus: body.nextStatus,
    });

    return jsonOk({ message }, 201);
  } catch (err) {
    return handleRouteError(err);
  }
}
