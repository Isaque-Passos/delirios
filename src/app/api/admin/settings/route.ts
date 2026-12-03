import { z } from "zod";
import { UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import { getSiteSettings } from "@/lib/settings/settings";
import { handleRouteError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const settingsSchema = z.object({
  instagramHandle: z.string().trim().min(2).max(80).optional(),
  officialEmail: z.string().trim().email().nullable().optional(),
  supportChannelNote: z.string().trim().max(400).optional(),
  aboutSummary: z.string().trim().min(10).max(2000).optional(),
  aboutHistory: z.string().trim().max(5000).optional(),
  commissionJoinText: z.string().trim().min(10).max(2000).optional(),
  boardMembersJson: z
    .array(z.object({ name: z.string().trim().min(2), role: z.string().trim().min(2) }))
    .optional(),
  privacyPolicyText: z.string().trim().max(5000).optional(),
  cancellationPolicyText: z.string().trim().max(5000).optional(),
  deliveryPolicyText: z.string().trim().max(5000).optional(),
  deliveryFeeCents: z.number().int().min(0).max(100_000).nullable().optional(),
  deliveryDeadlineText: z.string().trim().max(160).nullable().optional(),
  deliveryConfigReady: z.boolean().optional(),
  reservationTtlMinutes: z.number().int().min(5).max(120).optional(),
  salesEnabled: z.boolean().optional(),
  receivingAccountSummary: z.string().trim().max(300).optional(),
});

export async function GET() {
  try {
    await requireRole([UserRole.ADMIN]);
    const settings = await getSiteSettings();
    return jsonOk({ settings });
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function PATCH(request: Request) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const body = await parseJsonBody(request, settingsSchema);
    await getSiteSettings();

    const updated = await prisma.siteSettings.update({
      where: { id: "default" },
      data: {
        ...body,
        boardMembersJson: body.boardMembersJson as object | undefined,
      },
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorRole: admin.role,
      action: "ADMIN_SETTINGS_UPDATED",
      entityType: "SiteSettings",
      entityId: "default",
      summary: "Configurações institucionais/operacionais atualizadas",
    });

    return jsonOk({ settings: updated });
  } catch (err) {
    return handleRouteError(err);
  }
}
