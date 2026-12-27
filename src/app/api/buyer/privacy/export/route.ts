import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/auth/session";
import { checkRateLimit, recordAuditLog } from "@/lib/audit/audit";
import { exportUserData } from "@/lib/privacy/data-subject";
import { handleRouteError, jsonError } from "@/lib/http/api-utils";

export const dynamic = "force-dynamic";

/** Download dos dados do titular em JSON (LGPD art. 18, II e V). */
export async function GET() {
  try {
    const user = await requireSessionUser();
    const limit = await checkRateLimit(`privacy:export:${user.id}`, 10, 60_000 * 60);
    if (!limit.allowed) {
      return jsonError("Muitas exportações seguidas. Tente de novo mais tarde.", 429);
    }

    const data = await exportUserData(user.id);
    await recordAuditLog({
      actorUserId: user.id,
      actorRole: user.role,
      action: "LGPD_DATA_EXPORT",
      entityType: "User",
      entityId: user.id,
      summary: "Titular baixou cópia dos próprios dados",
    });

    const date = new Date().toISOString().slice(0, 10);
    return new NextResponse(JSON.stringify(data, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="meus-dados-atletica-delirio-${date}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
