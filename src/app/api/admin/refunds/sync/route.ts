import { UserRole } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { syncProcessingRefunds } from "@/lib/cancellations/service";
import { handleRouteError, jsonOk } from "@/lib/http/api-utils";

/** Consulta no provedor os reembolsos "em processamento" e conclui os que já foram aprovados ou recusados. */
export async function POST() {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const summary = await syncProcessingRefunds({ actorUserId: admin.id, actorRole: admin.role });
    return jsonOk({ summary });
  } catch (err) {
    return handleRouteError(err);
  }
}
