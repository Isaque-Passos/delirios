"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatCentsBRL } from "@/lib/format";

export interface LotOption {
  id: string;
  name: string;
  priceCents: number;
  maxPerOrder: number;
  available: number;
}

interface Props {
  eventId: string;
  salesOpen: boolean;
  lots: LotOption[];
  defaultName?: string;
  defaultEmail?: string;
  defaultPhone?: string;
  checkoutEnabled: boolean;
}

export function EventTicketCheckout({
  eventId,
  salesOpen,
  lots,
  defaultName = "",
  defaultEmail = "",
  defaultPhone = "",
  checkoutEnabled,
}: Props) {
  const router = useRouter();
  const [quantities, setQuantities] = useState<Record<string, number>>(() => {
    const firstAvailable = lots.find((l) => l.available > 0);
    return firstAvailable ? { [firstAvailable.id]: 1 } : {};
  });
  const [buyerName, setBuyerName] = useState(defaultName);
  const [buyerEmail, setBuyerEmail] = useState(defaultEmail);
  const [buyerPhone, setBuyerPhone] = useState(defaultPhone);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedItems = lots
    .map((lot) => ({ lot, quantity: quantities[lot.id] ?? 0 }))
    .filter((entry) => entry.quantity > 0);

  const totalCents = selectedItems.reduce(
    (sum, item) => sum + item.lot.priceCents * item.quantity,
    0
  );

  function updateQty(lot: LotOption, nextQty: number) {
    const clamped = Math.max(0, Math.min(nextQty, lot.maxPerOrder, lot.available));
    setQuantities((prev) => ({ ...prev, [lot.id]: clamped }));
  }

  async function handleCheckout(e: React.FormEvent) {
    e.preventDefault();
    if (selectedItems.length === 0) {
      setError("Selecione pelo menos 1 ingresso.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/orders/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId,
          buyerName,
          buyerEmail,
          buyerPhone: buyerPhone || null,
          items: selectedItems.map((i) => ({
            ticketLotId: i.lot.id,
            quantity: i.quantity,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.orderId) {
          // Reserva feita, Pix pendente: leva o comprador ao pedido para gerar o Pix de novo
          router.push(`/pedidos/${data.orderId}`);
          return;
        }
        setError(data.error || "Não foi possível reservar seus ingressos.");
        return;
      }

      router.push(`/pedidos/${data.order.id}`);
    } catch {
      setError("Erro de conexão ao gerar cobrança Pix.");
    } finally {
      setSubmitting(false);
    }
  }

  if (!salesOpen || !checkoutEnabled) {
    return (
      <div className="alert">
        {!salesOpen
          ? "As vendas para este evento ainda não estão abertas."
          : "Checkout desativado até a confirmação da conta recebedora em produção."}
      </div>
    );
  }

  return (
    <form onSubmit={handleCheckout} style={{ display: "grid", gap: "20px" }}>
      {error && (
        <div role="alert" className="alert alert-error">
          {error}
        </div>
      )}

      <div>
        <h3 style={{ fontSize: "26px", color: "var(--gold)", marginBottom: "12px" }}>
          1. Escolha os ingressos
        </h3>
        <div style={{ display: "grid", gap: "12px" }}>
          {lots.map((lot) => {
            const qty = quantities[lot.id] ?? 0;
            const soldOut = lot.available <= 0;
            return (
              <div
                key={lot.id}
                style={{
                  border: "1px solid var(--border-gold)",
                  padding: "16px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "12px",
                  background: "rgba(16, 14, 15, 0.55)",
                }}
              >
                <div>
                  <strong style={{ fontSize: "17px", display: "block" }}>{lot.name}</strong>
                  <span className="tabular" style={{ color: "var(--gold)", fontWeight: 700 }}>
                    {formatCentsBRL(lot.priceCents)}
                  </span>{" "}
                  <span style={{ fontSize: "12px", color: "var(--muted)" }}>
                    · {soldOut ? "Esgotado" : `${lot.available} disponível(is) · máx ${lot.maxPerOrder}/pedido`}
                  </span>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <button
                    type="button"
                    aria-label={`Diminuir quantidade de ${lot.name}`}
                    className="btn btn-outline"
                    style={{ minHeight: "40px", padding: "6px 14px" }}
                    disabled={qty <= 0 || soldOut}
                    onClick={() => updateQty(lot, qty - 1)}
                  >
                    −
                  </button>
                  <span className="tabular" style={{ minWidth: "24px", textAlign: "center", fontWeight: 700 }}>
                    {qty}
                  </span>
                  <button
                    type="button"
                    aria-label={`Aumentar quantidade de ${lot.name}`}
                    className="btn btn-outline"
                    style={{ minHeight: "40px", padding: "6px 14px" }}
                    disabled={soldOut || qty >= Math.min(lot.maxPerOrder, lot.available)}
                    onClick={() => updateQty(lot, qty + 1)}
                  >
                    +
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div>
        <h3 style={{ fontSize: "26px", color: "var(--gold)", marginBottom: "12px" }}>
          2. Dados do comprador
        </h3>
        <div style={{ display: "grid", gap: "14px" }}>
          <div className="field">
            <label htmlFor="ticket-buyer-name">Nome completo</label>
            <input
              id="ticket-buyer-name"
              required
              minLength={2}
              value={buyerName}
              onChange={(e) => setBuyerName(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="ticket-buyer-email">E-mail para receber confirmação</label>
            <input
              id="ticket-buyer-email"
              type="email"
              required
              value={buyerEmail}
              onChange={(e) => setBuyerEmail(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="ticket-buyer-phone">WhatsApp / Telefone (opcional)</label>
            <input
              id="ticket-buyer-phone"
              value={buyerPhone}
              onChange={(e) => setBuyerPhone(e.target.value)}
              placeholder="(34) 99999-9999"
            />
          </div>
        </div>
      </div>

      <div
        style={{
          borderTop: "1px solid var(--border-gold)",
          paddingTop: "16px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "16px",
        }}
      >
        <div>
          <p style={{ marginBottom: "2px", fontSize: "12px", color: "var(--muted)" }}>
            Total dos ingressos (sem cobrança de frete)
          </p>
          <p className="tabular" style={{ marginBottom: 0, fontSize: "28px", fontWeight: 700, color: "var(--gold)" }}>
            {formatCentsBRL(totalCents)}
          </p>
        </div>

        <p style={{ fontSize: "12px", color: "var(--muted)", marginBottom: 0 }}>
          Seus dados serão usados para processar o pedido, conforme a{" "}
          <Link href="/privacidade" target="_blank" style={{ color: "var(--gold)", textDecoration: "underline" }}>
            Política de Privacidade
          </Link>
          .
        </p>

        <button
          type="submit"
          className="btn btn-gold"
          disabled={submitting || selectedItems.length === 0}
        >
          {submitting ? "Reservando e gerando Pix..." : "Gerar Pix e reservar ingressos ↗"}
        </button>
      </div>
    </form>
  );
}
