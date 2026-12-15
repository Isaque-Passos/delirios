"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { formatCentsBRL } from "@/lib/format";
import {
  clearProvisionalCart,
  readProvisionalCart,
  writeProvisionalCart,
  type ProvisionalCartItem,
} from "@/lib/cart/client-cart";

interface CatalogProduct {
  id: string;
  name: string;
  slug: string;
  isConcept: boolean;
  status: string;
  variants: Array<{
    id: string;
    sku: string;
    label: string;
    priceCents: number;
    stockAvailable: number;
  }>;
}

interface DeliveryInfo {
  configured: boolean;
  city: string;
  state: string;
  feeCents: number | null;
  deadlineText: string | null;
}

interface Props {
  defaultName?: string;
  defaultEmail?: string;
  defaultPhone?: string;
  checkoutEnabled: boolean;
}

export function CartCheckoutClient({
  defaultName = "",
  defaultEmail = "",
  defaultPhone = "",
  checkoutEnabled,
}: Props) {
  const router = useRouter();
  const [cart, setCart] = useState<ProvisionalCartItem[]>([]);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [deliveryInfo, setDeliveryInfo] = useState<DeliveryInfo | null>(null);
  const [loading, setLoading] = useState(true);

  const [buyerName, setBuyerName] = useState(defaultName);
  const [buyerEmail, setBuyerEmail] = useState(defaultEmail);
  const [buyerPhone, setBuyerPhone] = useState(defaultPhone);
  const [recipientName, setRecipientName] = useState(defaultName);
  const [recipientPhone, setRecipientPhone] = useState(defaultPhone);
  const [street, setStreet] = useState("");
  const [number, setNumber] = useState("");
  const [complement, setComplement] = useState("");
  const [neighborhood, setNeighborhood] = useState("");
  const [city, setCity] = useState("Araxá");
  const [state, setState] = useState("MG");
  const [zipCode, setZipCode] = useState("");
  const [notes, setNotes] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function refreshCatalog() {
    try {
      const res = await fetch("/api/products", { cache: "no-store" });
      const data = await res.json();
      setProducts(data.products ?? []);
      setDeliveryInfo(data.delivery ?? null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    setCart(readProvisionalCart());
    refreshCatalog();
  }, []);

  const variantLookup = new Map<
    string,
    { productName: string; label: string; sku: string; priceCents: number; stockAvailable: number }
  >();
  for (const p of products) {
    if (p.isConcept || p.status !== "ACTIVE") continue;
    for (const v of p.variants) {
      variantLookup.set(v.id, {
        productName: p.name,
        label: v.label,
        sku: v.sku,
        priceCents: v.priceCents,
        stockAvailable: v.stockAvailable,
      });
    }
  }

  const detailedItems = cart
    .map((item) => {
      const info = variantLookup.get(item.variantId);
      return info ? { ...item, ...info } : null;
    })
    .filter((i): i is NonNullable<typeof i> => Boolean(i));

  const subtotalCents = detailedItems.reduce(
    (sum, item) => sum + item.priceCents * item.quantity,
    0
  );
  const deliveryFeeCents = deliveryInfo?.feeCents ?? 0;
  const totalCents = subtotalCents + deliveryFeeCents;

  function updateItemQty(variantId: string, nextQty: number) {
    const next =
      nextQty <= 0
        ? cart.filter((i) => i.variantId !== variantId)
        : cart.map((i) => (i.variantId === variantId ? { ...i, quantity: nextQty } : i));
    setCart(next);
    writeProvisionalCart(next);
  }

  async function handleCheckout(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/orders/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          buyerName,
          buyerEmail,
          buyerPhone,
          items: detailedItems.map((i) => ({
            variantId: i.variantId,
            quantity: i.quantity,
          })),
          delivery: {
            recipientName,
            recipientPhone,
            street,
            number,
            complement: complement || null,
            neighborhood,
            city,
            state,
            zipCode,
            notes: notes || null,
          },
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        if (data.orderId) {
          // Reserva feita, Pix pendente: leva o comprador ao pedido para gerar o Pix de novo
          clearProvisionalCart();
          router.push(`/pedidos/${data.orderId}`);
          return;
        }
        setError(data.error || "Não foi possível finalizar o pedido.");
        await refreshCatalog();
        return;
      }
      clearProvisionalCart();
      router.push(`/pedidos/${data.order.id}`);
    } catch {
      setError("Erro de conexão ao gerar pedido Pix.");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return <p>Carregando disponibilidade atualizada no servidor...</p>;
  }

  if (detailedItems.length === 0) {
    return (
      <div className="alert" style={{ background: "#e9e2d6" }}>
        Seu carrinho de produtos está vazio. <Link href="/loja" style={{ textDecoration: "underline", fontWeight: 700 }}>Voltar para a loja</Link>.
      </div>
    );
  }

  const canSubmit = Boolean(deliveryInfo?.configured && checkoutEnabled);

  return (
    <form onSubmit={handleCheckout} style={{ display: "grid", gap: "28px" }}>
      {error && (
        <div role="alert" className="alert alert-error">
          {error}
        </div>
      )}

      {!deliveryInfo?.configured && (
        <div role="status" className="alert alert-error">
          Taxa e prazo de entrega em Araxá/MG ainda não estão configurados. O checkout permanece bloqueado até definição administrativa.
        </div>
      )}

      <div style={{ background: "#e9e2d6", padding: "22px", border: "1px solid var(--border-light)" }}>
        <h2 style={{ fontSize: "28px", color: "var(--wine)", marginBottom: "14px" }}>
          Itens no carrinho (validados no servidor)
        </h2>
        <div style={{ display: "grid", gap: "12px" }}>
          {detailedItems.map((item) => (
            <div
              key={item.variantId}
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "12px",
                paddingBottom: "12px",
                borderBottom: "1px solid var(--border-light)",
              }}
            >
              <div>
                <strong>{item.productName}</strong> — {item.label}
                <div style={{ fontSize: "12px", color: "var(--ink-muted)" }}>
                  SKU: {item.sku} · Preço unitário: {formatCentsBRL(item.priceCents)} · Estoque atual: {item.stockAvailable}
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <button
                  type="button"
                  className="btn btn-outline-dark"
                  style={{ minHeight: "36px", padding: "4px 12px" }}
                  onClick={() => updateItemQty(item.variantId, item.quantity - 1)}
                >
                  −
                </button>
                <span className="tabular" style={{ fontWeight: 700 }}>{item.quantity}</span>
                <button
                  type="button"
                  className="btn btn-outline-dark"
                  style={{ minHeight: "36px", padding: "4px 12px" }}
                  disabled={item.quantity >= item.stockAvailable}
                  onClick={() => updateItemQty(item.variantId, item.quantity + 1)}
                >
                  +
                </button>
                <strong className="tabular" style={{ minWidth: "90px", textAlign: "right" }}>
                  {formatCentsBRL(item.priceCents * item.quantity)}
                </strong>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "22px" }}>
        <div style={{ background: "#e9e2d6", padding: "22px", border: "1px solid var(--border-light)", display: "grid", gap: "14px" }}>
          <h2 style={{ fontSize: "28px", color: "var(--wine)", marginBottom: "4px" }}>
            Dados do comprador
          </h2>
          <div className="field">
            <label htmlFor="cart-buyer-name">Nome completo</label>
            <input id="cart-buyer-name" required value={buyerName} onChange={(e) => setBuyerName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="cart-buyer-email">E-mail</label>
            <input id="cart-buyer-email" type="email" required value={buyerEmail} onChange={(e) => setBuyerEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="cart-buyer-phone">WhatsApp / Telefone</label>
            <input id="cart-buyer-phone" required minLength={8} value={buyerPhone} onChange={(e) => setBuyerPhone(e.target.value)} />
          </div>
        </div>

        <div style={{ background: "#e9e2d6", padding: "22px", border: "1px solid var(--border-light)", display: "grid", gap: "12px" }}>
          <h2 style={{ fontSize: "28px", color: "var(--wine)", marginBottom: "4px" }}>
            Entrega em Araxá/MG
          </h2>
          <div className="field">
            <label htmlFor="deliv-rec">Quem recebe</label>
            <input id="deliv-rec" required value={recipientName} onChange={(e) => setRecipientName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="deliv-phone">Telefone para entrega</label>
            <input id="deliv-phone" required minLength={8} value={recipientPhone} onChange={(e) => setRecipientPhone(e.target.value)} />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: "10px" }}>
            <div className="field">
              <label htmlFor="deliv-street">Rua / Avenida</label>
              <input id="deliv-street" required value={street} onChange={(e) => setStreet(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="deliv-num">Número</label>
              <input id="deliv-num" required value={number} onChange={(e) => setNumber(e.target.value)} />
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
            <div className="field">
              <label htmlFor="deliv-neigh">Bairro</label>
              <input id="deliv-neigh" required value={neighborhood} onChange={(e) => setNeighborhood(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="deliv-comp">Complemento</label>
              <input id="deliv-comp" value={complement} onChange={(e) => setComplement(e.target.value)} />
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1.2fr", gap: "10px" }}>
            <div className="field">
              <label htmlFor="deliv-city">Cidade</label>
              <input id="deliv-city" required value={city} onChange={(e) => setCity(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="deliv-state">UF</label>
              <input id="deliv-state" required value={state} onChange={(e) => setState(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="deliv-zip">CEP</label>
              <input id="deliv-zip" required minLength={8} value={zipCode} onChange={(e) => setZipCode(e.target.value)} placeholder="38180-000" />
            </div>
          </div>
          <div className="field">
            <label htmlFor="deliv-notes">Ponto de referência / observações</label>
            <input id="deliv-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          </div>
        </div>
      </div>

      <div
        style={{
          background: "#e9e2d6",
          padding: "22px",
          border: "1px solid var(--wine)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "16px",
        }}
      >
        <div className="tabular">
          <div>Subtotal dos produtos: <strong>{formatCentsBRL(subtotalCents)}</strong></div>
          <div>
            Taxa de entrega ({deliveryInfo?.deadlineText || "prazo a definir"}):{" "}
            <strong>{deliveryInfo?.configured ? formatCentsBRL(deliveryFeeCents) : "Não configurada"}</strong>
          </div>
          <div style={{ fontSize: "24px", color: "var(--wine)", marginTop: "4px" }}>
            Total a pagar via Pix: <strong>{formatCentsBRL(totalCents)}</strong>
          </div>
        </div>

        <p style={{ fontSize: "12px", color: "var(--ink-muted)", marginBottom: 0 }}>
          Seus dados serão usados para processar o pedido, conforme a{" "}
          <Link href="/privacidade" target="_blank" style={{ color: "var(--wine)", textDecoration: "underline" }}>
            Política de Privacidade
          </Link>
          .
        </p>

        <button type="submit" className="btn btn-wine" disabled={submitting || !canSubmit}>
          {submitting ? "Reservando estoque e gerando Pix..." : "Finalizar pedido e gerar Pix ↗"}
        </button>
      </div>
    </form>
  );
}
