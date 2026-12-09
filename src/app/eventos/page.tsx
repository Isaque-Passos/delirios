import Link from "next/link";
import { EventStatus } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { releaseExpiredReservationsThrottled } from "@/lib/payments/service";
import { formatCentsBRL, formatDateTimeBR } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function EventosPage() {
  await releaseExpiredReservationsThrottled();
  const events = await prisma.event.findMany({
    where: { status: { in: [EventStatus.PUBLISHED, EventStatus.DRAFT, EventStatus.CLOSED] } },
    orderBy: [{ status: "asc" }, { startsAt: "asc" }],
    include: {
      ticketLots: { where: { active: true }, orderBy: { sortOrder: "asc" } },
    },
  });

  return (
    <section className="surface-black" style={{ padding: "64px 0", minHeight: "65vh" }}>
      <div className="container">
        <p className="eyebrow eyebrow-gold">AGENDA OFICIAL</p>
        <h1 style={{ fontSize: "clamp(44px, 5vw, 68px)", marginBottom: "14px" }}>
          Festas e encontros da <em style={{ color: "var(--gold)", fontStyle: "italic" }}>Delírio.</em>
        </h1>
        <p style={{ color: "var(--muted)", maxWidth: "660px", marginBottom: "36px" }}>
          Festas abertas ao público organizadas pela Atlética Delírio (Biomedicina — UNIARAXÁ).
          Pedidos de ingressos são processados separadamente dos pedidos da loja e não têm cobrança de frete.
        </p>

        {events.length === 0 ? (
          <div className="alert">
            Nenhum evento divulgado no momento. Volte em breve para acompanhar as novidades.
          </div>
        ) : (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
              gap: "24px",
            }}
          >
            {events.map((ev) => {
              const occupied = ev.ticketLots.reduce(
                (s, l) => s + l.quantityReserved + l.quantitySold,
                0
              );
              const remainingCap = Math.max(0, ev.totalCapacity - occupied);
              const firstLot = ev.ticketLots[0];
              const isDraft = ev.status === EventStatus.DRAFT;
              const isClosed = ev.status === EventStatus.CLOSED;

              return (
                <article
                  key={ev.id}
                  style={{
                    background: "#171214",
                    border: "1px solid var(--border-gold)",
                    padding: "24px",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    gap: "18px",
                  }}
                >
                  <div>
                    {ev.imageUrl && (
                      <img
                        src={ev.imageUrl}
                        alt={ev.title}
                        style={{
                          width: "100%",
                          aspectRatio: "16/9",
                          objectFit: "cover",
                          marginBottom: "16px",
                          background: "var(--deep)",
                        }}
                      />
                    )}
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "10px" }}>
                      <span
                        className={`badge ${
                          isDraft ? "badge-warn" : isClosed ? "badge-danger" : "badge-gold"
                        }`}
                      >
                        {isDraft
                          ? "Rascunho — Dados pendentes"
                          : isClosed
                          ? "Encerrado"
                          : ev.salesOpen
                          ? "Vendas abertas"
                          : "Publicado — Vendas fechadas"}
                      </span>
                      {ev.isSample && <span className="badge badge-wine">Exemplo Homologação</span>}
                    </div>
                    <h2 style={{ fontSize: "34px", marginBottom: "10px" }}>{ev.title}</h2>
                    <p style={{ color: "var(--muted)", fontSize: "14px" }}>{ev.description}</p>
                  </div>

                  <div>
                    <p style={{ fontSize: "13px", color: "var(--gold)", marginBottom: "14px" }}>
                      <strong>Quando:</strong>{" "}
                      {ev.startsAt ? formatDateTimeBR(ev.startsAt) : "Data e horário a confirmar"}
                      <br />
                      <strong>Local:</strong> {ev.venueName || "A confirmar"} ({ev.city})
                      <br />
                      {!isDraft && (
                        <>
                          <strong>Disponibilidade geral:</strong>{" "}
                          <span className="tabular">{remainingCap}</span> de {ev.totalCapacity} vagas
                          {firstLot ? ` · A partir de ${formatCentsBRL(firstLot.priceCents)}` : ""}
                        </>
                      )}
                    </p>
                    <Link href={`/eventos/${ev.slug}`} className="btn btn-gold">
                      {isDraft ? "Ver informações do rascunho" : "Selecionar ingresso"} ↗
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
