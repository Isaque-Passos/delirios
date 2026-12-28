"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { formatCentsBRL, formatDateTimeBR } from "@/lib/format";

interface OrderDetail {
  id: string;
  code: string;
  orderType: "TICKET" | "PRODUCT";
  status: string;
  buyerName: string;
  buyerEmail: string;
  subtotalCents: number;
  deliveryFeeCents: number;
  totalCents: number;
  reservationExpiresAt: string | null;
  paidAt: string | null;
  event: { id: string; slug: string; title: string; startsAt: string | null; venueName: string | null } | null;
  items: Array<{
    id: string;
    titleSnapshot: string;
    variantSnapshot: string | null;
    unitPriceCentsSnapshot: number;
    quantity: number;
    totalCentsSnapshot: number;
  }>;
  latestPayment: {
    id: string;
    provider: string;
    status: string;
    amountCents: number;
    pixQrCode: string | null;
    pixQrCodeBase64: string | null;
    expiresAt: string | null;
    rawStatusDetail: string | null;
  } | null;
  tickets: Array<{
    id: string;
    code: string;
    status: string;
    holderName: string;
    lotName: string;
    usedAt: string | null;
    qrDataUrl: string;
  }>;
  delivery: {
    status: string;
    street: string;
    number: string;
    neighborhood: string;
    city: string;
    state: string;
    feeCents: number;
    estimatedDeadlineText: string;
  } | null;
}

const ORDER_STATUS_LABEL: Record<string, string> = {
  PENDING_PAYMENT: "Aguardando pagamento Pix",
  PAID: "Pagamento confirmado",
  EXPIRED: "Reserva expirada",
  CANCELLED: "Cancelado",
  NEEDS_RECONCILIATION: "Pagamento após prazo — em reconciliação",
  REFUND_REQUESTED: "Reembolso solicitado",
  PARTIALLY_REFUNDED: "Reembolsado parcialmente",
  REFUNDED: "Reembolsado",
};

const DELIVERY_STATUS_LABEL: Record<string, string> = {
  AWAITING_PREPARATION: "Aguardando preparação",
  PREPARING: "Em preparação",
  OUT_FOR_DELIVERY: "Saiu para entrega",
  DELIVERED: "Entregue",
  CANCELLED: "Cancelada",
};

export function OrderTrackingClient({
  orderId,
  showHomologSimulator,
}: {
  orderId: string;
  showHomologSimulator: boolean;
}) {
  const [order, setOrder] = useState<OrderDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [pixError, setPixError] = useState<string | null>(null);

  const loadOrder = useCallback(async () => {
    try {
      const res = await fetch(`/api/orders/${orderId}`, { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Não foi possível carregar o pedido.");
        return;
      }
      setOrder(data.order);
      setError(null);
    } catch {
      setError("Erro de conexão ao consultar o pedido.");
    }
  }, [orderId]);

  useEffect(() => {
    loadOrder();
  }, [loadOrder]);

  useEffect(() => {
    if (!order || order.status !== "PENDING_PAYMENT") return;
    const timer = setInterval(() => {
      loadOrder();
    }, 4000);
    return () => clearInterval(timer);
  }, [order, loadOrder]);

  async function handleCopyPix(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false);
    }
  }

  async function regeneratePix() {
    setRegenerating(true);
    setPixError(null);
    try {
      const res = await fetch(`/api/orders/${orderId}/pix`, { method: "POST" });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        setPixError(d.error || "Não foi possível gerar o Pix agora. Tente novamente em instantes.");
      }
      await loadOrder();
    } catch {
      setPixError("Erro de conexão ao gerar o Pix.");
    } finally {
      setRegenerating(false);
    }
  }

  async function simulateWebhook(outcome: "APPROVED" | "EXPIRED" | "REJECTED") {
    setSimulating(true);
    try {
      const res = await fetch("/api/payments/homologation/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, outcome }),
      });
      if (!res.ok) {
        const d = await res.json();
        setError(d.error || "Falha ao simular webhook.");
      } else {
        await loadOrder();
      }
    } finally {
      setSimulating(false);
    }
  }

  if (error) {
    return (
      <div role="alert" className="alert alert-error">
        {error}{" "}
        <Link href="/entrar" style={{ textDecoration: "underline", fontWeight: 700 }}>
          Entrar na minha conta
        </Link>
      </div>
    );
  }

  if (!order) {
    return <p>Carregando detalhes do pedido...</p>;
  }

  const isPending = order.status === "PENDING_PAYMENT";
  const pix = order.latestPayment;
  // Cobrança recusada ou cancelada ainda tem QR Code salvo, mas ele não pode mais ser pago
  const payablePix = pix?.pixQrCode && (pix.status === "PENDING" || pix.status === "APPROVED") ? pix : null;
  const pixRefused = pix?.status === "REJECTED" || pix?.status === "CANCELLED";

  return (
    <div style={{ display: "grid", gap: "24px" }}>
      <div
        style={{
          background: "#171214",
          border: "1px solid var(--border-gold)",
          padding: "24px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "16px",
        }}
      >
        <div>
          <span className="badge badge-gold">{ORDER_STATUS_LABEL[order.status] ?? order.status}</span>
          <h1 style={{ fontSize: "44px", margin: "10px 0 4px" }}>Pedido {order.code}</h1>
          <p style={{ color: "var(--muted)", marginBottom: 0, fontSize: "14px" }}>
            Comprador: {order.buyerName} ({order.buyerEmail})
          </p>
        </div>

        <div style={{ textAlign: "right" }}>
          <span style={{ fontSize: "12px", color: "var(--muted)", display: "block" }}>Valor total</span>
          <strong className="tabular" style={{ fontSize: "34px", color: "var(--gold)" }}>
            {formatCentsBRL(order.totalCents)}
          </strong>
        </div>
      </div>

      {isPending && !payablePix && (
        <div className="alert" style={{ display: "grid", gap: "12px" }}>
          <span>
            {pixRefused
              ? "O pagamento não foi aceito. Seus itens continuam reservados: gere um novo Pix antes que a reserva expire."
              : "Seus itens estão reservados, mas a cobrança Pix ainda não foi gerada. Toque no botão para gerar o Pix antes que a reserva expire."}
          </span>
          {pixError && <span role="alert">{pixError}</span>}
          <button
            type="button"
            className="btn btn-gold"
            onClick={regeneratePix}
            disabled={regenerating}
          >
            {regenerating ? "Gerando Pix..." : "Gerar Pix"}
          </button>
        </div>
      )}

      {isPending && payablePix && (
        <div
          style={{
            background: "#171214",
            border: "1px solid var(--gold)",
            padding: "24px",
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
            gap: "24px",
            alignItems: "center",
          }}
        >
          <div style={{ textAlign: "center" }}>
            {payablePix.pixQrCodeBase64 && (
              <img
                src={`data:image/png;base64,${payablePix.pixQrCodeBase64}`}
                alt="QR Code Pix para pagamento do pedido"
                style={{ width: "240px", height: "240px", margin: "0 auto", background: "var(--cream)", padding: "8px" }}
              />
            )}
          </div>

          <div style={{ display: "grid", gap: "14px" }}>
            <div>
              <span className="badge badge-warn">
                {payablePix.provider === "HOMOLOGATION_MOCK" ? "PIX DE HOMOLOGAÇÃO (TESTE)" : "PIX MERCADO PAGO"}
              </span>
              <h2 style={{ fontSize: "32px", marginTop: "10px", marginBottom: "6px" }}>
                Pague com Pix para confirmar
              </h2>
              <p style={{ color: "var(--muted)", fontSize: "13px", marginBottom: 0 }}>
                Reserva válida até:{" "}
                <strong style={{ color: "var(--gold)" }}>
                  {formatDateTimeBR(order.reservationExpiresAt)}
                </strong>{" "}
                (horário de Brasília). O status é confirmado automaticamente pelo servidor após notificação do provedor.
              </p>
            </div>

            <div className="field">
              <label htmlFor="pix-copy-paste">Código Pix Copia e Cola</label>
              <textarea
                id="pix-copy-paste"
                readOnly
                rows={3}
                value={payablePix.pixQrCode!}
                style={{ fontSize: "12px", fontFamily: "monospace" }}
              />
            </div>

            <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-gold"
                onClick={() => handleCopyPix(payablePix.pixQrCode!)}
              >
                {copied ? "Código copiado ✓" : "Copiar código Pix"}
              </button>
              <button type="button" className="btn btn-outline" onClick={loadOrder}>
                Atualizar status
              </button>
            </div>

            {showHomologSimulator && payablePix.provider === "HOMOLOGATION_MOCK" && (
              <div style={{ borderTop: "1px dashed rgba(219, 183, 103, 0.4)", paddingTop: "14px" }}>
                <p style={{ fontSize: "12px", color: "var(--gold)", marginBottom: "8px" }}>
                  Controles exclusivos de homologação (dispara webhook assinado no backend):
                </p>
                <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="btn btn-wine"
                    disabled={simulating}
                    onClick={() => simulateWebhook("APPROVED")}
                  >
                    Simular Pix aprovado (Webhook)
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline"
                    disabled={simulating}
                    onClick={() => simulateWebhook("EXPIRED")}
                  >
                    Simular Pix expirado
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline"
                    disabled={simulating}
                    onClick={() => simulateWebhook("REJECTED")}
                  >
                    Simular Pix recusado
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {order.status === "NEEDS_RECONCILIATION" && (
        <div role="alert" className="alert alert-error">
          O pagamento foi identificado após o vencimento da reserva. Para evitar venda acima do estoque/capacidade, nenhum ingresso ou item foi liberado automaticamente. Nossa equipe fará a reconciliação e estorno na sua Área do Comprador.
        </div>
      )}

      {order.tickets.length > 0 && (
        <div style={{ background: "#171214", border: "1px solid var(--border-gold)", padding: "24px" }}>
          <h2 style={{ fontSize: "34px", color: "var(--gold)", marginBottom: "14px" }}>
            Seus ingressos ({order.tickets.length})
          </h2>
          <p style={{ color: "var(--muted)", fontSize: "13px", marginBottom: "18px" }}>
            Cada ingresso possui um QR Code individual e sem dados pessoais embutidos. Apresente na portaria do evento.
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))", gap: "18px" }}>
            {order.tickets.map((ticket) => (
              <div
                key={ticket.id}
                style={{
                  background: "var(--cream)",
                  color: "var(--ink)",
                  padding: "18px",
                  border: "2px solid var(--gold)",
                  display: "grid",
                  gap: "10px",
                  justifyItems: "center",
                  textAlign: "center",
                }}
              >
                <span className={`badge ${ticket.status === "VALID" ? "badge-ok" : "badge-danger"}`}>
                  {ticket.status === "VALID"
                    ? "Válido"
                    : ticket.status === "USED"
                    ? "Já utilizado"
                    : ticket.status === "REFUNDED"
                    ? "Reembolsado"
                    : "Cancelado"}
                </span>
                <img
                  src={ticket.qrDataUrl}
                  alt={`QR Code do ingresso ${ticket.code}`}
                  style={{ width: "200px", height: "200px" }}
                />
                <strong className="tabular" style={{ fontSize: "20px", color: "var(--wine)" }}>
                  {ticket.code}
                </strong>
                <div style={{ fontSize: "13px" }}>
                  <div><strong>{ticket.lotName}</strong></div>
                  <div>Portador: {ticket.holderName}</div>
                  {ticket.usedAt && (
                    <div style={{ color: "var(--ink-muted)" }}>
                      Entrada em {formatDateTimeBR(ticket.usedAt)}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {order.delivery && (
        <div style={{ background: "#171214", border: "1px solid var(--border-gold)", padding: "24px" }}>
          <h2 style={{ fontSize: "32px", color: "var(--gold)", marginBottom: "10px" }}>
            Acompanhamento da entrega em {order.delivery.city}/{order.delivery.state}
          </h2>
          <p style={{ marginBottom: "8px" }}>
            Situação atual:{" "}
            <strong style={{ color: "var(--gold)" }}>
              {DELIVERY_STATUS_LABEL[order.delivery.status] ?? order.delivery.status}
            </strong>
          </p>
          <p style={{ color: "var(--muted)", fontSize: "14px", marginBottom: 0 }}>
            Endereço: {order.delivery.street}, {order.delivery.number} — {order.delivery.neighborhood} ({order.delivery.city}/{order.delivery.state}) · Prazo: {order.delivery.estimatedDeadlineText}
          </p>
        </div>
      )}

      <div style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "24px" }}>
        <h2 style={{ fontSize: "28px", marginBottom: "12px" }}>Itens registrados no pedido</h2>
        <ul style={{ margin: 0, paddingLeft: "18px", display: "grid", gap: "6px" }}>
          {order.items.map((item) => (
            <li key={item.id}>
              {item.quantity}x <strong>{item.titleSnapshot}</strong>
              {item.variantSnapshot ? ` (${item.variantSnapshot})` : ""} —{" "}
              <span className="tabular">{formatCentsBRL(item.totalCentsSnapshot)}</span>
            </li>
          ))}
        </ul>
        <div style={{ marginTop: "18px", display: "flex", gap: "12px", flexWrap: "wrap" }}>
          <Link href="/minha-conta" className="btn btn-outline">
            Ir para Área do Comprador ↗
          </Link>
          <Link href="/suporte" className="btn btn-outline">
            Precisa de ajuda? Abrir chamado ↗
          </Link>
        </div>
      </div>
    </div>
  );
}
