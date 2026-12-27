import { UserRole } from "@prisma/client";
import { requireRole } from "@/lib/auth/session";
import { getPaymentSetupStatus } from "@/lib/payments/status";
import { handleRouteError, jsonOk } from "@/lib/http/api-utils";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireRole([UserRole.ADMIN]);
    return jsonOk(await getPaymentSetupStatus());
  } catch (err) {
    return handleRouteError(err);
  }
}
