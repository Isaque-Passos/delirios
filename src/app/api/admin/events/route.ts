import { z } from "zod";
import { EventStatus, UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import { slugify } from "@/lib/format";
import { handleRouteError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const eventSchema = z.object({
  title: z.string().trim().min(3, "Título obrigatório.").max(140),
  description: z.string().trim().min(10, "Descrição obrigatória.").max(3000),
  imageUrl: z.string().trim().max(300).optional().nullable(),
  venueName: z.string().trim().max(160).optional().nullable(),
  venueAddress: z.string().trim().max(240).optional().nullable(),
  city: z.string().trim().max(80).default("Araxá/MG"),
  startsAt: z.string().datetime().optional().nullable(),
  endsAt: z.string().datetime().optional().nullable(),
  totalCapacity: z.number().int().min(0).max(50000),
  rulesText: z.string().trim().max(3000).default(""),
  status: z.nativeEnum(EventStatus).default(EventStatus.DRAFT),
  salesOpen: z.boolean().default(false),
});

export async function POST(request: Request) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const body = await parseJsonBody(request, eventSchema);
    const baseSlug = slugify(body.title) || "evento-delirio";
    const slug = `${baseSlug}-${Date.now().toString(36).slice(-4)}`;

    const created = await prisma.event.create({
      data: {
        slug,
        title: body.title,
        description: body.description,
        imageUrl: body.imageUrl || "/assets/mascote.jpg",
        venueName: body.venueName || null,
        venueAddress: body.venueAddress || null,
        city: body.city,
        startsAt: body.startsAt ? new Date(body.startsAt) : null,
        endsAt: body.endsAt ? new Date(body.endsAt) : null,
        totalCapacity: body.totalCapacity,
        rulesText: body.rulesText,
        status: body.status,
        salesOpen: body.status === EventStatus.PUBLISHED ? body.salesOpen : false,
      },
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorRole: admin.role,
      action: "ADMIN_EVENT_CREATED",
      entityType: "Event",
      entityId: created.id,
      summary: `Evento criado: ${created.title} (${created.status})`,
    });

    return jsonOk({ event: created }, 201);
  } catch (err) {
    return handleRouteError(err);
  }
}
