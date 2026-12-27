import Link from "next/link";
import { EventStatus, ProductStatus } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { formatCentsBRL, formatDateTimeBR } from "@/lib/format";
import { getSiteSettings } from "@/lib/settings/settings";
import styles from "./page.module.css";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [settings, events, products] = await Promise.all([
    getSiteSettings(),
    prisma.event.findMany({
      where: { status: { in: [EventStatus.PUBLISHED, EventStatus.DRAFT] } },
      orderBy: [{ status: "asc" }, { startsAt: "asc" }],
      include: {
        ticketLots: { where: { active: true }, orderBy: { priceCents: "asc" } },
      },
      take: 4,
    }),
    prisma.product.findMany({
      where: { status: { in: [ProductStatus.ACTIVE, ProductStatus.OUT_OF_STOCK, ProductStatus.DRAFT] } },
      orderBy: [{ isConcept: "asc" }, { createdAt: "desc" }],
      include: { variants: { where: { active: true } } },
      take: 4,
    }),
  ]);

  return (
    <>
      <section className={styles.hero} aria-labelledby="hero-title">
        <div className={styles.heroWord} aria-hidden="true">
          DELÍRIO<span>✳</span>
        </div>

        <div className={styles.heroLayout}>
          <div className={styles.heroCopy}>
            <p className="eyebrow eyebrow-gold">CIÊNCIA NA VEIA. LOUCURA NA MEDIDA.</p>
            <h1 id="hero-title">
              Tem coisa que
              <br />
              só quem é
              <br />
              <em>Delírio</em> sente.
            </h1>
            <p className={styles.heroLead}>
              Festas, encontros e integração da Biomedicina do UNIARAXÁ.
            </p>
            <div className={styles.heroActions}>
              <Link className="btn btn-gold" href="/eventos">
                Ver festas e ingressos <span aria-hidden="true">↗</span>
              </Link>
              <Link className="btn btn-outline" href="/loja">
                Explorar loja <span aria-hidden="true">↗</span>
              </Link>
            </div>
          </div>

          <div className={styles.heroArt}>
            <div className={styles.orbit} aria-hidden="true" />
            <img
              src="/assets/mascote.jpg"
              alt="Mascote da Atlética Delírio: morcego preto de olhos dourados, asas vinho e jaleco branco, segurando um frasco."
              width={1086}
              height={1448}
            />
          </div>
        </div>
      </section>

      <div className={styles.ribbon} aria-hidden="true">
        <div className={styles.ribbonTrack}>
          FORA DO ÓBVIO <span>✳</span> INTEGRAÇÃO UNIVERSITÁRIA <span>✳</span> SOMOS DELÍRIO{" "}
          <span>✳</span> FESTAS & ENCONTROS <span>✳</span> BIOMEDICINA UNIARAXÁ
        </div>
      </div>

      <section id="essencia" className={`${styles.section} surface-cream`} aria-labelledby="about-title">
        <div className="container">
          <div className={styles.aboutGrid}>
            <h2 id="about-title">
              A ciência une.
              <br />A vivência <em>contagia.</em>
            </h2>
            <div>
              <p className={styles.aboutLead}>{settings.aboutSummary}</p>
              <Link className={styles.textLink} href="/sobre">
                Conheça a Atlética Delírio <span aria-hidden="true">↗</span>
              </Link>
            </div>
          </div>
        </div>
      </section>

      <section className={`${styles.section} surface-black`} aria-labelledby="events-title">
        <div className="container">
          <div className={styles.sectionHeading}>
            <div>
              <h2 id="events-title">
                Próximas festas e <em>encontros.</em>
              </h2>
            </div>
            <Link className="btn btn-outline" href="/eventos">
              Agenda completa <span aria-hidden="true">↗</span>
            </Link>
          </div>

          {events.length === 0 ? (
            <div className="alert">Nenhum evento marcado por enquanto.</div>
          ) : (
            <div className={styles.cardsGrid}>
              {events.map((ev) => {
                const minPrice = ev.ticketLots[0]?.priceCents ?? null;
                const isDraft = ev.status === EventStatus.DRAFT;
                return (
                  <article key={ev.id} className={styles.darkCard}>
                    <div>
                      {(isDraft || ev.isSample) && (
                        <span className={`badge ${isDraft ? "badge-warn" : "badge-gold"}`}>
                          {isDraft ? "Em breve" : "Exemplo Homologação"}
                        </span>
                      )}
                      <h3>{ev.title}</h3>
                    </div>
                    <div>
                      <p style={{ fontSize: "13px", color: "var(--gold)", marginBottom: "12px" }}>
                        {ev.startsAt ? formatDateTimeBR(ev.startsAt) : "Data a confirmar"} ·{" "}
                        {ev.venueName || "Local a confirmar"}
                        {minPrice !== null ? ` · A partir de ${formatCentsBRL(minPrice)}` : ""}
                      </p>
                      <Link className="btn btn-gold" href={`/eventos/${ev.slug}`}>
                        {isDraft ? "Ver detalhes" : "Ver ingressos"} <span aria-hidden="true">↗</span>
                      </Link>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <section className={`${styles.section} surface-cream`} aria-labelledby="store-title">
        <div className="container">
          <div className={styles.sectionHeading}>
            <div>
              <h2 id="store-title" style={{ color: "var(--ink)" }}>
                Nossa <em style={{ color: "var(--wine)", fontStyle: "italic" }}>loja.</em>
              </h2>
            </div>
            <Link className="btn btn-wine" href="/loja">
              Ir para a loja <span aria-hidden="true">↗</span>
            </Link>
          </div>

          <div className={styles.cardsGrid}>
            {products.map((product) => {
              const images = Array.isArray(product.imagesJson) ? (product.imagesJson as string[]) : [];
              const firstImg = images[0] || "/assets/escudo.jpg";
              const minVariantPrice =
                product.variants.length > 0
                  ? Math.min(...product.variants.map((v) => v.priceCents))
                  : product.basePriceCents;
              const badge = product.isConcept
                ? "Conceito — Sem venda"
                : product.isSample
                ? "Exemplo Homologação"
                : product.status === ProductStatus.ACTIVE
                ? null
                : "Esgotado";
              return (
                <article key={product.id} className={styles.lightCard}>
                  <div>
                    <img src={firstImg} alt={product.name} />
                    {badge && (
                      <div style={{ marginTop: "14px" }}>
                        <span className={`badge ${product.isConcept ? "badge-warn" : "badge-wine"}`}>{badge}</span>
                      </div>
                    )}
                    <h3>{product.name}</h3>
                  </div>
                  <div>
                    <p className="tabular" style={{ fontWeight: 700, color: "var(--wine)", marginBottom: "10px" }}>
                      {product.isConcept ? "Valor a definir" : formatCentsBRL(minVariantPrice)}
                    </p>
                    <Link className="btn btn-outline-dark" href={`/loja/${product.slug}`}>
                      Ver detalhes ↗
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      </section>

      <section className={`${styles.section} ${styles.movement}`} aria-labelledby="movement-title">
        <div className="container">
          <h2 id="movement-title">
            Seu próximo capítulo pode ser um <em>delírio.</em>
          </h2>
          <div className={styles.movementBottom}>
            <p style={{ color: "#e3cfd5", maxWidth: "560px", marginBottom: 0 }}>
              Ficou com alguma dúvida? Fale com a gente.
            </p>
            <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
              <Link className="btn btn-gold" href="/sobre">
                Sobre a atlética ↗
              </Link>
              <Link className="btn btn-outline" href="/suporte">
                Falar com o suporte ↗
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
