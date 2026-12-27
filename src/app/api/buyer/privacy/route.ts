import { prisma } from "@/lib/db/prisma";
import { requireSessionUser } from "@/lib/auth/session";
import { getAccountDeletionBlockers } from "@/lib/privacy/data-subject";
import { handleRouteError, jsonOk } from "@/lib/http/api-utils";

export const dynamic = "force-dynamic";

/** Situação de privacidade da conta: ciência da política e se a exclusão está liberada. */
export async function GET() {
  try {
    const sessionUser = await requireSessionUser();
    const [user, blockers] = await Promise.all([
      prisma.user.findUnique({
        where: { id: sessionUser.id },
        select: { privacyAcceptedAt: true, privacyPolicyVersion: true, passwordHash: true, role: true },
      }),
      getAccountDeletionBlockers(sessionUser.id),
    ]);
    return jsonOk({
      privacyAcceptedAt: user?.privacyAcceptedAt ?? null,
      privacyPolicyVersion: user?.privacyPolicyVersion ?? null,
      hasPassword: Boolean(user?.passwordHash),
      canSelfDelete: user?.role === "BUYER",
      deletionBlockers: blockers,
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
