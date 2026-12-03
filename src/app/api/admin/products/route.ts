import { z } from "zod";
import { ProductStatus, UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { recordAuditLog } from "@/lib/audit/audit";
import { slugify } from "@/lib/format";
import { handleRouteError, jsonOk, parseJsonBody } from "@/lib/http/api-utils";

const productSchema = z.object({
  name: z.string().trim().min(2).max(140),
  description: z.string().trim().min(5).max(3000),
  images: z.array(z.string().trim().min(1)).default(["/assets/escudo.jpg"]),
  basePriceCents: z.number().int().min(0).max(5_000_000).nullable().optional(),
  status: z.nativeEnum(ProductStatus).default(ProductStatus.DRAFT),
  isConcept: z.boolean().default(false),
});

export async function POST(request: Request) {
  try {
    const admin = await requireRole([UserRole.ADMIN]);
    const body = await parseJsonBody(request, productSchema);
    const slug = `${slugify(body.name) || "produto"}-${Date.now().toString(36).slice(-4)}`;

    const created = await prisma.product.create({
      data: {
        slug,
        name: body.name,
        description: body.description,
        imagesJson: body.images,
        basePriceCents: body.basePriceCents ?? null,
        status: body.isConcept ? ProductStatus.DRAFT : body.status,
        isConcept: body.isConcept,
      },
    });

    await recordAuditLog({
      actorUserId: admin.id,
      actorRole: admin.role,
      action: "ADMIN_PRODUCT_CREATED",
      entityType: "Product",
      entityId: created.id,
      summary: `Produto cadastrado: ${created.name} (${created.status})`,
    });

    return jsonOk({ product: created }, 201);
  } catch (err) {
    return handleRouteError(err);
  }
}
