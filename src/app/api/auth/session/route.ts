import { getCurrentSessionUser, revokeCurrentSession } from "@/lib/auth/session";
import { handleRouteError, jsonOk } from "@/lib/http/api-utils";

export async function POST() {
  try {
    await revokeCurrentSession();
    return jsonOk({ ok: true });
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function GET() {
  try {
    const user = await getCurrentSessionUser();
    return jsonOk({ user });
  } catch (err) {
    return handleRouteError(err);
  }
}
