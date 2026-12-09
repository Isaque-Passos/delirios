import { notFound } from "next/navigation";
import { EventStatus } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { getCurrentSessionUser } from "@/lib/auth/session";
import { releaseExpiredReservationsThrottled } from "@/lib/payments/service";
import { getOperationalGuards } from "@/lib/settings/settings";
import { formatDateTimeBR } from "@/lib/format";
import { EventTicketCheckout } from "@/components/EventTicketCheckout";

export const dynamic = "force-dynamic";

export default async function EventDetailPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  await releaseExpiredReservationsThrottled();

  const [event, sessionUser, guards] = await Promise.all([
    prisma.event.findUnique({
      where: { slug },
      include: {
        ticketLots: { where: { active: true }, orderBy: { sortOrder: "asc" } },
      },
    }),
    getCurrentSessionUser(),
    getOperationalGuards(),
  ]);

  if (!event) notFound();

  const totalOccupied = event.ticketLots.reduce(
    (s, l) => s + l.quantityReserved + l.quantitySold,
    0
  );
  const remainingCap = Math.max(0, event.totalCapacity - totalOccupied);

  const lotOptions = event.ticketLots.map((l) => ({
    id: l.id,
    name: l.name,
    priceCents: l.priceCents,
    maxPerOrder: l.maxPerOrder,
    available: Math.min(
      remainingCap,
      Math.max(0, l.quantityTotal - l.quantityReserved - l.quantitySold)
    ),
  }));

  return (
    <section className="surface-black" style={{ padding: "56px 0", minHeight: "70vh" }}>
      <div className="container" style={{ maxWidth: "1000px" }}>
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginBottom: "14px" }}>
          <span className="badge badge-gold">
            {event.status === EventStatus.DRAFT
              ? "Rascunho — Em confirmação"
              : event.status === EventStatus.PUBLISHED
              ? "Evento publicado"
              : "Encerrado"}
          </span>
          {event.isSample && <span className="badge badge-wine">Exemplo Homologação</span>}
        </div>

        <h1 style={{ fontSize: "clamp(42px, 5vw, 66px)", marginBottom: "16px" }}>
          {event.title}
        </h1>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
            gap: "32px",
            alignItems: "start",
          }}
        >
          <div>
            {event.imageUrl && (
              <img
                src={event.imageUrl}
                alt={event.title}
                style={{
                  width: "100%",
                  aspectRatio: "4/3",
                  objectFit: "cover",
                  background: "var(--deep)",
                  marginBottom: "20px",
                }}
              />
            )}
            <p style={{ color: "#dfd3d7", marginBottom: "18px" }}>{event.description}</p>
            <div style={{ borderTop: "1px solid var(--border-dark)", paddingTop: "16px", fontSize: "14px", color: "var(--muted)" }}>
              <p style={{ marginBottom: "8px" }}>
                <strong style={{ color: "var(--gold)" }}>Data e horário:</strong>{" "}
                {event.startsAt ? formatDateTimeBR(event.startsAt) : "A confirmar"}
              </p>
              <p style={{ marginBottom: "8px" }}>
                <strong style={{ color: "var(--gold)" }}>Local:</strong>{" "}
                {event.venueName || "A confirmar"} {event.venueAddress ? `— ${event.venueAddress}` : ""} ({event.city})
              </p>
              <p style={{ marginBottom: "8px" }}>
                <strong style={{ color: "var(--gold)" }}>Capacidade restante:</strong>{" "}
                <span className="tabular">{remainingCap}</span> de {event.totalCapacity}
              </p>
              {event.rulesText && (
                <p style={{ marginBottom: 0, whiteSpace: "pre-line" }}>
                  <strong style={{ color: "var(--gold)" }}>Regras:</strong> {event.rulesText}
                </p>
              )}
            </div>
          </div>

          <div
            style={{
              background: "#171214",
              border: "1px solid var(--border-gold)",
              padding: "24px",
            }}
          >
            {event.status === EventStatus.DRAFT ? (
              <div className="alert">
                Este evento está salvo como <strong>rascunho</strong>. Data, local, valores e lotes ainda estão sendo confirmados pela diretoria da Atlética Delírio.
              </div>
            ) : (
              <EventTicketCheckout
                eventId={event.id}
                salesOpen={event.status === EventStatus.PUBLISHED && event.salesOpen}
                lots={lotOptions}
                defaultName={sessionUser?.name ?? ""}
                defaultEmail={sessionUser?.email ?? ""}
                defaultPhone={sessionUser?.phone ?? ""}
                checkoutEnabled={guards.ticketCheckoutEnabled}
              />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
