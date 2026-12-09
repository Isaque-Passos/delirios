import { notFound } from "next/navigation";
import { ProductStatus } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { releaseExpiredReservationsThrottled } from "@/lib/payments/service";
import { ProductDetailClient } from "@/components/ProductDetailClient";

export const dynamic = "force-dynamic";

export default async function ProductDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  await releaseExpiredReservationsThrottled();

  const product = await prisma.product.findUnique({
    where: { slug },
    include: {
      variants: { where: { active: true }, orderBy: { label: "asc" } },
    },
  });

  if (!product) notFound();
  const images = Array.isArray(product.imagesJson) ? (product.imagesJson as string[]) : [];

  return (
    <section className="surface-cream" style={{ padding: "56px 0", minHeight: "70vh" }}>
      <div className="container" style={{ maxWidth: "980px" }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
            gap: "32px",
            alignItems: "start",
          }}
        >
          <div style={{ display: "grid", gap: "12px" }}>
            {(images.length > 0 ? images : ["/assets/escudo.jpg"]).map((img, i) => (
              <img
                key={i}
                src={img}
                alt={`${product.name} imagem ${i + 1}`}
                style={{ width: "100%", aspectRatio: "4/3", objectFit: "cover", background: "var(--deep)" }}
              />
            ))}
          </div>

          <div style={{ background: "#e9e2d6", padding: "26px", border: "1px solid var(--border-light)" }}>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "10px" }}>
              <span className={`badge ${product.isConcept ? "badge-warn" : "badge-wine"}`}>
                {product.isConcept ? "Conceito — Sem venda" : product.status}
              </span>
              {product.isSample && <span className="badge badge-wine">Exemplo Homologação</span>}
            </div>
            <h1 style={{ fontSize: "clamp(36px, 4.5vw, 54px)", color: "var(--wine)", marginBottom: "14px" }}>
              {product.name}
            </h1>
            <p style={{ color: "var(--ink-muted)", marginBottom: "20px" }}>{product.description}</p>

            <ProductDetailClient
              productName={product.name}
              isConcept={product.isConcept}
              isActive={product.status === ProductStatus.ACTIVE}
              variants={product.variants.map((v) => ({
                id: v.id,
                sku: v.sku,
                label: v.label,
                size: v.size,
                color: v.color,
                priceCents: v.priceCents,
                stockAvailable: v.stockAvailable,
              }))}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
