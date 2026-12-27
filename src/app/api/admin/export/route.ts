import { UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { requireRole } from "@/lib/auth/session";
import { formatCentsBRL, formatDateTimeBR } from "@/lib/format";
import { handleRouteError } from "@/lib/http/api-utils";

function csvCell(value: string | number | null | undefined): string {
  const raw = value === null || value === undefined ? "" : String(value);
  // Previne formula injection em Excel/Planilhas
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function GET(request: Request) {
  try {
    await requireRole([UserRole.ADMIN]);
    const url = new URL(request.url);
    const type = url.searchParams.get("type") ?? "orders";
    const eventId = url.searchParams.get("eventId");

    if (type === "tickets") {
      const tickets = await prisma.ticket.findMany({
        where: eventId ? { eventId } : undefined,
        orderBy: { createdAt: "desc" },
        include: {
          event: { select: { title: true } },
          ticketLot: { select: { name: true } },
          order: { select: { code: true, status: true } },
          checkedInBy: { select: { name: true } },
        },
      });

      const header = ["CodigoIngresso", "Pedido", "Evento", "Lote", "Portador", "Email", "Status", "CheckInEm", "Operador"];
      const rows = tickets.map((t) =>
        [
          t.code,
          t.order.code,
          t.event.title,
          t.ticketLot.name,
          t.holderName,
          t.holderEmail,
          t.status,
          t.usedAt ? formatDateTimeBR(t.usedAt) : "",
          t.checkedInBy?.name ?? "",
        ]
          .map(csvCell)
          .join(",")
      );

      return new Response([header.join(","), ...rows].join("\n"), {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="delirio-ingressos.csv"',
        },
      });
    }

    const orders = await prisma.order.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        items: true,
        delivery: true,
      },
    });

    const header = ["CodigoPedido", "Tipo", "Status", "Comprador", "Email", "Subtotal", "Frete", "Total", "Entrega", "CriadoEm"];
    const rows = orders.map((o) =>
      [
        o.code,
        o.orderType,
        o.status,
        o.buyerNameSnapshot,
        o.buyerEmailSnapshot,
        formatCentsBRL(o.subtotalCents),
        formatCentsBRL(o.deliveryFeeCents),
        formatCentsBRL(o.totalCents),
        o.delivery?.status ?? "N/A",
        formatDateTimeBR(o.createdAt),
      ]
        .map(csvCell)
        .join(",")
    );

    return new Response([header.join(","), ...rows].join("\n"), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="delirio-pedidos.csv"',
      },
    });
  } catch (err) {
    return handleRouteError(err);
  }
}
