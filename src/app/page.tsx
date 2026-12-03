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
        <div className={styles.heroMeta}>
          <span>
            ARAXÁ, MG <span className={styles.metaPlus}>+</span>
          </span>
        </div>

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
              Do laboratório à pista. Festas, encontros e integração universitária para a Biomedicina do UNIARAXÁ.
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
            <span className={styles.artNote}>
              BIOMEDICINA UNIARAXÁ
              <br />
              INTEGRAÇÃO UNIVERSITÁRIA
            </span>
          </div>
        </div>

        <div className={styles.heroBottom}>
          <span>
            FESTAS ABERTAS AO PÚBLICO.
            <br />
            PARTICIPAÇÃO ABERTA AOS ALUNOS.
          </span>
          <Link href="#essencia">
            DESCUBRA A ATLÉTICA DELÍRIO <span aria-hidden="true">↓</span>
          </Link>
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
          <p className="eyebrow eyebrow-wine">A NOSSA ESSÊNCIA</p>
          <div className={styles.aboutGrid}>
            <h2 id="about-title">
              A ciência une.
              <br />A vivência <em>contagia.</em>
            </h2>
            <div>
              <p className={styles.aboutLead}>{settings.aboutSummary}</p>
              <p className={styles.aboutBody}>{settings.commissionJoinText}</p>
              <Link className={styles.textLink} href="/sobre">
                Conheça a Atlética Delírio <span aria-hidden="true">↗</span>
              </Link>
            </div>
          </div>

          <div className={styles.values}>
            <div>
              <h3>Festas abertas.</h3>
              <p>Encontros e eventos abertos ao público para reunir a turma de Biomedicina e convidados.</p>
            </div>
            <div>
              <h3>Motivo pra juntar.</h3>
              <p>Integração fora da sala de aula para transformar colegas de curso em comunidade.</p>
            </div>
            <div>
              <h3>Orgulho de vestir.</h3>
              <p>Vinho, dourado, preto e vermelho com a identidade oficial do nosso escudo e mascote.</p>
            </div>
          </div>
        </div>
      </section>

      <section className={`${styles.section} surface-black`} aria-labelledby="events-title">
        <div className="container">
          <div className={styles.sectionHeading}>
            <div>
              <p className="eyebrow eyebrow-gold">MARQUE PRESENÇA</p>
              <h2 id="events-title">
                Próximas festas e <em>encontros.</em>
              </h2>
            </div>
            <Link className="btn btn-outline" href="/eventos">
              Agenda completa <span aria-hidden="true">↗</span>
            </Link>
          </div>

          {events.length === 0 ? (
            <div className="alert">
              Nenhum evento publicado no momento. Assim que a organização confirmar data e local, os ingressos aparecerão aqui.
            </div>
          ) : (
            <div className={styles.cardsGrid}>
              {events.map((ev) => {
                const minPrice = ev.ticketLots[0]?.priceCents ?? null;
                const isDraft = ev.status === EventStatus.DRAFT;
                return (
                  <article key={ev.id} className={styles.darkCard}>
                    <div>
                      <span className={`badge ${isDraft ? "badge-warn" : "badge-gold"}`}>
                        {isDraft ? "Rascunho — Em breve" : ev.isSample ? "Exemplo Homologação" : "Publicado"}
                      </span>
                      <h3>{ev.title}</h3>
                      <p style={{ color: "var(--muted)", fontSize: "14px" }}>{ev.description}</p>
                    </div>
                    <div>
                      <p style={{ fontSize: "13px", color: "var(--gold)", marginBottom: "12px" }}>
                        {ev.startsAt ? formatDateTimeBR(ev.startsAt) : "Data e horário a confirmar"} ·{" "}
                        {ev.venueName || "Local a confirmar"}
                        {minPrice !== null ? ` · A partir de ${formatCentsBRL(minPrice)}` : ""}
                      </p>
                      <Link className="btn btn-gold" href={`/eventos/${ev.slug}`}>
                        {isDraft ? "Ver rascunho" : "Ver lotes e ingresso"} <span aria-hidden="true">↗</span>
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
              <p className="eyebrow eyebrow-wine">VISTA ESSA IDEIA</p>
              <h2 id="store-title" style={{ color: "var(--ink)" }}>
                Loja e prévia da <em style={{ color: "var(--wine)", fontStyle: "italic" }}>coleção.</em>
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
              return (
                <article key={product.id} className={styles.lightCard}>
                  <div>
                    <img src={firstImg} alt={product.name} />
                    <div style={{ marginTop: "14px" }}>
                      <span className={`badge ${product.isConcept ? "badge-warn" : "badge-wine"}`}>
                        {product.isConcept
                          ? "Conceito — Sem venda"
                          : product.isSample
                          ? "Exemplo Homologação"
                          : product.status === "ACTIVE"
                          ? "Disponível"
                          : "Esgotado"}
                      </span>
                    </div>
                    <h3>{product.name}</h3>
                    <p style={{ fontSize: "13px", color: "var(--ink-muted)" }}>{product.description}</p>
                  </div>
                  <div>
                    <p className="tabular" style={{ fontWeight: 700, color: "var(--wine)", marginBottom: "10px" }}>
                      {product.isConcept ? "Valor a definir" : formatCentsBRL(minVariantPrice)}
                    </p>
                    <Link className="btn btn-outline-dark" href={`/loja/${product.slug}`}>
                      {product.isConcept ? "Ver proposta conceitual" : "Escolher variante"} ↗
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
          <p className="eyebrow eyebrow-gold">O MELHOR DA FACULDADE É VIVER JUNTO</p>
          <h2 id="movement-title">
            Seu próximo capítulo pode ser um <em>delírio.</em>
          </h2>
          <div className={styles.movementBottom}>
            <p style={{ color: "#e3cfd5", maxWidth: "560px", marginBottom: 0 }}>
              Ficou com alguma dúvida sobre ingressos, entregas em Araxá ou funcionamento da comissão?
              Fale com a organização ou acompanhe seus pedidos.
            </p>
            <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
              <Link className="btn btn-gold" href="/sobre">
                Sobre e comissão ↗
              </Link>
              <Link className="btn btn-outline" href="/suporte">
                Contato e suporte ↗
              </Link>
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
