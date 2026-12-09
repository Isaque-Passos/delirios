import { ProductStatus } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { releaseExpiredReservationsThrottled } from "@/lib/payments/service";
import { getOperationalGuards } from "@/lib/settings/settings";
import { handleRouteError, jsonOk } from "@/lib/http/api-utils";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await releaseExpiredReservationsThrottled();
    const guards = await getOperationalGuards();

    const products = await prisma.product.findMany({
      where: {
        status: { in: [ProductStatus.ACTIVE, ProductStatus.OUT_OF_STOCK, ProductStatus.DRAFT] },
      },
      orderBy: [{ isConcept: "asc" }, { createdAt: "desc" }],
      include: {
        variants: {
          where: { active: true },
          orderBy: { label: "asc" },
        },
      },
    });

    return jsonOk({
      delivery: {
        configured: guards.deliveryConfigured,
        city: guards.settings.deliveryCity,
        state: guards.settings.deliveryState,
        feeCents: guards.settings.deliveryFeeCents,
        deadlineText: guards.settings.deliveryDeadlineText,
      },
      products: products.map((p) => ({
        id: p.id,
        slug: p.slug,
        name: p.name,
        description: p.description,
        images: Array.isArray(p.imagesJson) ? p.imagesJson : [],
        basePriceCents: p.basePriceCents,
        status: p.status,
        isConcept: p.isConcept,
        isSample: p.isSample,
        variants: p.variants.map((v) => ({
          id: v.id,
          sku: v.sku,
          label: v.label,
          size: v.size,
          color: v.color,
          priceCents: v.priceCents,
          stockAvailable: v.stockAvailable,
        })),
      })),
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
