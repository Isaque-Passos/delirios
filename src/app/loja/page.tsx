import Link from "next/link";
import { ProductStatus } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { releaseExpiredReservationsThrottled } from "@/lib/payments/service";
import { formatCentsBRL } from "@/lib/format";
import { getOperationalGuards } from "@/lib/settings/settings";

export const dynamic = "force-dynamic";

export default async function LojaPage() {
  await releaseExpiredReservationsThrottled();
  const [guards, products] = await Promise.all([
    getOperationalGuards(),
    prisma.product.findMany({
      where: {
        status: { in: [ProductStatus.ACTIVE, ProductStatus.OUT_OF_STOCK, ProductStatus.DRAFT] },
      },
      orderBy: [{ isConcept: "asc" }, { createdAt: "desc" }],
      include: {
        variants: { where: { active: true }, orderBy: { label: "asc" } },
      },
    }),
  ]);

  const activeProducts = products.filter((p) => !p.isConcept);
  const conceptProducts = products.filter((p) => p.isConcept);

  return (
    <section className="surface-cream" style={{ padding: "64px 0", minHeight: "65vh" }}>
      <div className="container">
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-end",
            flexWrap: "wrap",
            gap: "20px",
            marginBottom: "28px",
          }}
        >
          <div>
            <p className="eyebrow eyebrow-wine">LOJA INTEGRADA</p>
            <h1 style={{ fontSize: "clamp(42px, 5vw, 66px)", color: "var(--wine)", marginBottom: "10px" }}>
              Produtos da Atlética Delírio
            </h1>
            <p style={{ color: "var(--ink-muted)", maxWidth: "660px", marginBottom: 0 }}>
              Entregas em domicílio exclusivamente em <strong>Araxá/MG</strong>. Pedidos de produtos são finalizados separadamente dos pedidos de ingressos.
            </p>
          </div>
          <Link href="/carrinho" className="btn btn-wine">
            Abrir carrinho e checkout ↗
          </Link>
        </div>

        <div className="alert" style={{ marginBottom: "30px", borderColor: "rgba(66, 13, 32, 0.25)", background: "#e9e2d6" }}>
          {guards.deliveryConfigured ? (
            <>
              <strong>Entrega local em Araxá/MG:</strong> taxa de{" "}
              <span className="tabular">{formatCentsBRL(guards.settings.deliveryFeeCents)}</span> · prazo:{" "}
              {guards.settings.deliveryDeadlineText}.
            </>
          ) : (
            <>
              <strong>Entrega ainda não configurada:</strong> taxa e prazo de entrega precisam ser definidos pela organização antes da abertura de compras da loja.
            </>
          )}
        </div>

        <h2 style={{ fontSize: "34px", color: "var(--wine)", marginBottom: "18px" }}>
          Catálogo para compra
        </h2>
        {activeProducts.length === 0 ? (
          <div className="alert" style={{ marginBottom: "40px", background: "#e9e2d6" }}>
            Nenhum produto real aprovado para venda no momento. Acompanhe os conceitos em desenvolvimento abaixo ou o lançamento oficial pelo Instagram {guards.settings.instagramHandle}.
          </div>
        ) : (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
              gap: "22px",
              marginBottom: "48px",
            }}
          >
            {activeProducts.map((product) => {
              const images = Array.isArray(product.imagesJson) ? (product.imagesJson as string[]) : [];
              const totalStock = product.variants.reduce((s, v) => s + v.stockAvailable, 0);
              const minPrice =
                product.variants.length > 0
                  ? Math.min(...product.variants.map((v) => v.priceCents))
                  : product.basePriceCents;

              return (
                <article
                  key={product.id}
                  style={{
                    background: "#e9e2d6",
                    border: "1px solid var(--border-light)",
                    padding: "20px",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: "14px",
                  }}
                >
                  <div>
                    <img
                      src={images[0] || "/assets/escudo.jpg"}
                      alt={product.name}
                      style={{ width: "100%", aspectRatio: "4/3", objectFit: "cover", background: "var(--deep)" }}
                    />
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "14px" }}>
                      <span className={`badge ${totalStock > 0 ? "badge-ok" : "badge-danger"}`}>
                        {totalStock > 0 ? `${totalStock} em estoque` : "Esgotado"}
                      </span>
                      {product.isSample && <span className="badge badge-wine">Exemplo Homologação</span>}
                    </div>
                    <h3 style={{ fontSize: "28px", margin: "10px 0 6px" }}>{product.name}</h3>
                    <p style={{ fontSize: "13px", color: "var(--ink-muted)" }}>{product.description}</p>
                  </div>
                  <div>
                    <p className="tabular" style={{ fontWeight: 700, fontSize: "18px", color: "var(--wine)", marginBottom: "10px" }}>
                      {formatCentsBRL(minPrice)}
                    </p>
                    <Link href={`/loja/${product.slug}`} className="btn btn-wine">
                      Ver variantes e estoque ↗
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {conceptProducts.length > 0 && (
          <>
            <h2 style={{ fontSize: "34px", color: "var(--wine)", marginBottom: "8px" }}>
              Prévia conceitual (sem venda)
            </h2>
            <p style={{ color: "var(--ink-muted)", fontSize: "13px", marginBottom: "20px" }}>
              Propostas ilustrativas da coleção inicial. Não estão disponíveis para compra sem aprovação de arte final, preço e estoque.
            </p>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                gap: "20px",
              }}
            >
              {conceptProducts.map((product) => {
                const images = Array.isArray(product.imagesJson) ? (product.imagesJson as string[]) : [];
                return (
                  <article
                    key={product.id}
                    style={{
                      background: "#e9e2d6",
                      border: "1px dashed rgba(66, 13, 32, 0.3)",
                      padding: "20px",
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                      gap: "12px",
                    }}
                  >
                    <div>
                      <img
                        src={images[0] || "/assets/escudo.jpg"}
                        alt={product.name}
                        style={{ width: "100%", aspectRatio: "4/3", objectFit: "cover", background: "var(--deep)" }}
                      />
                      <div style={{ marginTop: "12px" }}>
                        <span className="badge badge-warn">Conceito — Indisponível para venda</span>
                      </div>
                      <h3 style={{ fontSize: "26px", margin: "10px 0 6px" }}>{product.name}</h3>
                      <p style={{ fontSize: "13px", color: "var(--ink-muted)" }}>{product.description}</p>
                    </div>
                    <Link href={`/loja/${product.slug}`} className="btn btn-outline-dark">
                      Ver detalhes do conceito ↗
                    </Link>
                  </article>
                );
              })}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
