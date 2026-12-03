import { z } from "zod";
import { UserRole } from "@prisma/client";
import { getRequestClientKey, requireRole } from "@/lib/auth/session";
import { checkRateLimit } from "@/lib/audit/audit";
import { lookupTicketForDoor } from "@/lib/tickets/service";
import { handleRouteError, jsonError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const lookupSchema = z.object({
  eventId: z.string().min(1),
  scannedValue: z.string().trim().min(2).max(200),
});

export async function POST(request: Request) {
  try {
    const user = await requireRole([UserRole.DOORKEEPER, UserRole.ADMIN]);
    const clientKey = await getRequestClientKey();
    const limit = await checkRateLimit(`portaria:lookup:${user.id}:${clientKey}`, 120, 60_000);
    if (!limit.allowed) {
      return jsonError("Muitas consultas em sequência na portaria.", 429);
    }

    const body = await parseJsonBody(request, lookupSchema);
    const result = await lookupTicketForDoor({
      eventId: body.eventId,
      scannedValue: body.scannedValue,
      operatorUserId: user.id,
      operatorRole: user.role,
    });

    return jsonOk(result);
  } catch (err) {
    return handleRouteError(err);
  }
}
