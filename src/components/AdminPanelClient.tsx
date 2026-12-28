"use client";

import { useCallback, useEffect, useState } from "react";
import { formatCentsBRL, formatDateTimeBR } from "@/lib/format";
import { PaymentStatusCard } from "@/components/PaymentStatusCard";

interface DashboardData {
  metrics: {
    ticketsSold: number;
    paidOrders: number;
    grossRevenueCents: number;
    refundsCount: number;
    refundsTotalCents: number;
    lowStockCount: number;
    pendingSupportCount: number;
    pendingCancellationsCount: number;
    reconciliationCount: number;
    processingRefundsCount: number;
    duplicatePaymentsCount: number;
  };
  duplicatePayments: Array<{
    orderId: string;
    orderCode: string;
    buyerName: string;
    paymentAttemptId: string;
    amountCents: number;
    approvedAt: string | null;
  }>;
  events: Array<{
    id: string;
    slug: string;
    title: string;
    description: string;
    imageUrl: string | null;
    status: string;
    salesOpen: boolean;
    totalCapacity: number;
    venueName: string | null;
    venueAddress: string | null;
    startsAt: string | null;
    rulesText: string;
    ticketLots: Array<{
      id: string;
      name: string;
      priceCents: number;
      quantityTotal: number;
      quantityReserved: number;
      quantitySold: number;
      maxPerOrder: number;
      active: boolean;
    }>;
  }>;
  products: Array<{
    id: string;
    name: string;
    description: string;
    imagesJson: unknown;
    basePriceCents: number | null;
    status: string;
    isConcept: boolean;
    variants: Array<{
      id: string;
      sku: string;
      label: string;
      size: string | null;
      color: string | null;
      priceCents: number;
      stockAvailable: number;
      stockReserved: number;
      active: boolean;
    }>;
  }>;
  orders: Array<{
    id: string;
    code: string;
    orderType: string;
    status: string;
    buyerNameSnapshot: string;
    buyerEmailSnapshot: string;
    totalCents: number;
    createdAt: string;
  }>;
  deliveries: Array<{
    id: string;
    status: string;
    recipientName: string;
    street: string;
    number: string;
    neighborhood: string;
    city: string;
    state: string;
    order: { code: string; status: string; buyerNameSnapshot: string };
  }>;
  cancellations: Array<{
    id: string;
    status: string;
    reason: string;
    physicalReturnRequired: boolean;
    physicalReturnStatus: string;
    order: { code: string; orderType: string; totalCents: number; status: string };
    refunds: Array<{ id: string; status: string; amountCents: number; providerRefundId: string | null }>;
  }>;
  supportTickets: Array<{
    id: string;
    protocol: string;
    requesterName: string;
    requesterEmail: string;
    subject: string;
    status: string;
    messages: Array<{ id: string; senderRole: string; body: string; createdAt: string }>;
  }>;
  auditLogs: Array<{
    id: string;
    action: string;
    summary: string;
    createdAt: string;
    actor: { name: string; role: string } | null;
  }>;
  settings: {
    instagramHandle: string;
    officialEmail: string | null;
    aboutSummary: string;
    aboutHistory: string;
    commissionJoinText: string;
    deliveryFeeCents: number | null;
    deliveryDeadlineText: string | null;
    deliveryConfigReady: boolean;
    salesEnabled: boolean;
    receivingAccountSummary: string;
  };
}

type AdminTab = "events" | "products" | "orders" | "cancellations" | "support" | "settings" | "audit";

function toSaoPauloLocalInput(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

function fromSaoPauloLocalInput(value: string): string | null {
  if (!value.trim()) return null;
  // Interpreta explicitamente no fuso oficial America/Sao_Paulo (-03:00)
  const parsed = new Date(`${value}:00-03:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

export function AdminPanelClient() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [tab, setTab] = useState<AdminTab>("events");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Event form state
  const [evTitle, setEvTitle] = useState("");
  const [evDesc, setEvDesc] = useState("");
  const [evVenue, setEvVenue] = useState("");
  const [evAddress, setEvAddress] = useState("");
  const [evDate, setEvDate] = useState("");
  const [evCap, setEvCap] = useState("100");
  const [evStatus, setEvStatus] = useState("DRAFT");

  // Lot form state
  const [lotEventId, setLotEventId] = useState("");
  const [lotName, setLotName] = useState("");
  const [lotPriceReais, setLotPriceReais] = useState("35.00");
  const [lotQty, setLotQty] = useState("50");

  // Product form state
  const [prodName, setProdName] = useState("");
  const [prodDesc, setProdDesc] = useState("");
  const [prodPriceReais, setProdPriceReais] = useState("79.90");
  const [prodImgUrl, setProdImgUrl] = useState("/assets/escudo.jpg");
  const [prodStatus, setProdStatus] = useState("ACTIVE");

  // Variant form state
  const [varProdId, setVarProdId] = useState("");
  const [varSku, setVarSku] = useState("");
  const [varLabel, setVarLabel] = useState("Vinho / M");
  const [varPriceReais, setVarPriceReais] = useState("79.90");
  const [varStock, setVarStock] = useState("10");

  // Stock adjustment
  const [stockDelta, setStockDelta] = useState<Record<string, string>>({});
  const [stockReason, setStockReason] = useState<Record<string, string>>({});

  // Inline editing states: Event, Lot, Product, Variant
  const [editingEventId, setEditingEventId] = useState<string | null>(null);
  const [editEvForm, setEditEvForm] = useState({
    title: "",
    description: "",
    venueName: "",
    venueAddress: "",
    startsAt: "",
    totalCapacity: "100",
    rulesText: "",
    imageUrl: "",
    status: "DRAFT",
    salesOpen: false,
  });

  const [editingLotId, setEditingLotId] = useState<string | null>(null);
  const [editLotForm, setEditLotForm] = useState({
    name: "",
    priceReais: "0.00",
    quantityTotal: "1",
    maxPerOrder: "4",
    active: true,
  });

  const [editingProdId, setEditingProdId] = useState<string | null>(null);
  const [editProdForm, setEditProdForm] = useState({
    name: "",
    description: "",
    basePriceReais: "",
    syncVariantsPrice: true,
    status: "DRAFT",
    isConcept: false,
    imageUrl: "/assets/escudo.jpg",
  });

  const [editingVarId, setEditingVarId] = useState<string | null>(null);
  const [editVarForm, setEditVarForm] = useState({
    sku: "",
    label: "",
    size: "",
    color: "",
    priceReais: "0.00",
    active: true,
  });

  // Support reply
  const [supReply, setSupReply] = useState<Record<string, string>>({});

  // Settings form
  const [setInstagram, setSetInstagram] = useState("");
  const [setEmail, setSetEmail] = useState("");
  const [setAbout, setSetAbout] = useState("");
  const [setHistory, setSetHistory] = useState("");
  const [setDeliveryFeeReais, setSetDeliveryFeeReais] = useState("");
  const [setDeliveryDeadline, setSetDeliveryDeadline] = useState("");
  const [setDeliveryReady, setSetDeliveryReady] = useState(false);
  const [setSalesEnabled, setSetSalesEnabled] = useState(false);
  const [setReceivingSummary, setSetReceivingSummary] = useState("");

  const loadDashboard = useCallback(async () => {
    const res = await fetch("/api/admin/dashboard", { cache: "no-store" });
    const json = (await res.json()) as DashboardData & { error?: string };
    if (!res.ok) {
      setError(json.error || "Erro ao carregar painel.");
      return;
    }
    setData(json);
    if (!json.events.some((event: { id: string }) => event.id === lotEventId)) {
      setLotEventId(json.events[0]?.id ?? "");
    }
    if (json.products.length > 0 && !varProdId) setVarProdId(json.products[0].id);
    setSetInstagram(json.settings.instagramHandle);
    setSetEmail(json.settings.officialEmail ?? "");
    setSetAbout(json.settings.aboutSummary);
    setSetHistory(json.settings.aboutHistory);
    setSetDeliveryFeeReais(
      json.settings.deliveryFeeCents !== null
        ? (json.settings.deliveryFeeCents / 100).toFixed(2)
        : ""
    );
    setSetDeliveryDeadline(json.settings.deliveryDeadlineText ?? "");
    setSetDeliveryReady(json.settings.deliveryConfigReady);
    setSetSalesEnabled(json.settings.salesEnabled);
    setSetReceivingSummary(json.settings.receivingAccountSummary);
  }, [lotEventId, varProdId]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  async function runAction(fn: () => Promise<Response>, okMsg: string) {
    setError(null);
    setMessage(null);
    const res = await fn();
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(json.error || "Operação falhou.");
      return false;
    }
    setMessage(okMsg);
    await loadDashboard();
    return true;
  }

  async function handleImageUpload(file: File | undefined) {
    if (!file) return;
    setError(null);
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch("/api/admin/uploads", { method: "POST", body: fd });
    const json = await res.json();
    if (!res.ok) {
      setError(json.error || "Falha no upload.");
      return;
    }
    setProdImgUrl(json.url);
    setMessage("Imagem validada e enviada com sucesso.");
  }

  if (!data) {
    return error ? <div className="alert alert-error">{error}</div> : <p>Carregando painel administrativo...</p>;
  }

  const m = data.metrics;

  return (
    <div style={{ display: "grid", gap: "24px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", flexWrap: "wrap", gap: "16px" }}>
        <div>
          <p className="eyebrow eyebrow-gold">GESTÃO OPERACIONAL · ATLÉTICA DELÍRIO</p>
          <h1 style={{ fontSize: "clamp(38px, 4.5vw, 56px)", marginBottom: 0 }}>Painel Administrativo</h1>
        </div>
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
          <a href="/api/admin/export?type=orders" className="btn btn-outline">
            Exportar pedidos (CSV)
          </a>
          <a href="/api/admin/export?type=tickets" className="btn btn-outline">
            Exportar ingressos (CSV)
          </a>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() =>
              runAction(
                () => fetch("/api/admin/refunds/sync", { method: "POST" }),
                "Reembolsos em processamento sincronizados com o provedor."
              )
            }
          >
            Sincronizar reembolsos{m.processingRefundsCount > 0 ? ` (${m.processingRefundsCount})` : ""}
          </button>
        </div>
      </div>

      {error && <div role="alert" className="alert alert-error">{error}</div>}
      {message && <div role="status" className="alert alert-ok">{message}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "12px" }}>
        {[
          { label: "Ingressos vendidos", value: String(m.ticketsSold) },
          { label: "Pedidos pagos", value: String(m.paidOrders) },
          { label: "Receita bruta", value: formatCentsBRL(m.grossRevenueCents) },
          { label: "Reembolsos", value: `${m.refundsCount} (${formatCentsBRL(m.refundsTotalCents)})` },
          { label: "Estoque baixo (<=5)", value: String(m.lowStockCount) },
          { label: "Chamados pendentes", value: String(m.pendingSupportCount) },
          { label: "Reconciliações", value: String(m.reconciliationCount) },
          { label: "Pix pagos em dobro", value: String(m.duplicatePaymentsCount) },
        ].map((kpi) => (
          <div key={kpi.label} style={{ background: "#171214", border: "1px solid var(--border-gold)", padding: "14px" }}>
            <div style={{ fontSize: "11px", color: "var(--muted)", textTransform: "uppercase", letterSpacing: "1px" }}>
              {kpi.label}
            </div>
            <strong className="tabular" style={{ fontSize: "22px", color: "var(--gold)" }}>
              {kpi.value}
            </strong>
          </div>
        ))}
      </div>

      <div role="tablist" aria-label="Seções administrativas" style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
        {(
          [
            ["events", "Eventos & Lotes"],
            ["products", "Produtos & Estoque"],
            ["orders", "Pedidos & Entregas"],
            ["cancellations", "Cancelamentos & Reembolsos"],
            ["support", "Chamados"],
            ["settings", "Institucional & Regras"],
            ["audit", "Auditoria"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className={`btn ${tab === id ? "btn-gold" : "btn-outline"}`}
            style={{ minHeight: "42px", padding: "8px 14px" }}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "events" && (
        <div style={{ display: "grid", gap: "22px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: "18px" }}>
            <form
              style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "20px", display: "grid", gap: "12px" }}
              onSubmit={async (e) => {
                e.preventDefault();
                const ok = await runAction(
                  () =>
                    fetch("/api/admin/events", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        title: evTitle,
                        description: evDesc,
                        venueName: evVenue || null,
                        venueAddress: evAddress || null,
                        startsAt: evDate ? new Date(evDate).toISOString() : null,
                        totalCapacity: Number(evCap) || 100,
                        status: evStatus,
                        salesOpen: evStatus === "PUBLISHED",
                      }),
                    }),
                  "Evento cadastrado."
                );
                if (ok) {
                  setEvTitle("");
                  setEvDesc("");
                }
              }}
            >
              <h2 style={{ fontSize: "28px", color: "var(--gold)", marginBottom: "4px" }}>Novo evento</h2>
              <div className="field">
                <label htmlFor="ev-title">Nome da festa / encontro</label>
                <input id="ev-title" required value={evTitle} onChange={(e) => setEvTitle(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="ev-desc">Descrição</label>
                <textarea id="ev-desc" required minLength={10} rows={3} value={evDesc} onChange={(e) => setEvDesc(e.target.value)} />
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <div className="field">
                  <label htmlFor="ev-venue">Local</label>
                  <input id="ev-venue" value={evVenue} onChange={(e) => setEvVenue(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="ev-cap">Capacidade total</label>
                  <input id="ev-cap" type="number" min={1} value={evCap} onChange={(e) => setEvCap(e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label htmlFor="ev-addr">Endereço em Araxá/MG</label>
                <input id="ev-addr" value={evAddress} onChange={(e) => setEvAddress(e.target.value)} />
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <div className="field">
                  <label htmlFor="ev-date">Data e hora (opcional)</label>
                  <input id="ev-date" type="datetime-local" value={evDate} onChange={(e) => setEvDate(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="ev-status">Status</label>
                  <select id="ev-status" value={evStatus} onChange={(e) => setEvStatus(e.target.value)}>
                    <option value="DRAFT">Rascunho</option>
                    <option value="PUBLISHED">Publicado (vendas abertas)</option>
                  </select>
                </div>
              </div>
              <button type="submit" className="btn btn-gold">Cadastrar evento</button>
            </form>

            <form
              style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "20px", display: "grid", gap: "12px" }}
              onSubmit={async (e) => {
                e.preventDefault();
                const cents = Math.round(Number(lotPriceReais.replace(",", ".")) * 100);
                const ok = await runAction(
                  () =>
                    fetch(`/api/admin/events/${lotEventId}/lots`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        name: lotName,
                        priceCents: cents,
                        quantityTotal: Number(lotQty) || 10,
                      }),
                    }),
                  "Lote adicionado ao evento."
                );
                if (ok) setLotName("");
              }}
            >
              <h2 style={{ fontSize: "28px", color: "var(--gold)", marginBottom: "4px" }}>Adicionar lote</h2>
              <div className="field">
                <label htmlFor="lot-ev">Evento</label>
                <select id="lot-ev" value={lotEventId} onChange={(e) => setLotEventId(e.target.value)}>
                  {data.events.map((ev) => (
                    <option key={ev.id} value={ev.id}>{ev.title}</option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="lot-name">Nome do lote</label>
                <input id="lot-name" required value={lotName} onChange={(e) => setLotName(e.target.value)} placeholder="Ex.: 1º Lote" />
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <div className="field">
                  <label htmlFor="lot-price">Preço (R$)</label>
                  <input id="lot-price" required value={lotPriceReais} onChange={(e) => setLotPriceReais(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="lot-qty">Quantidade</label>
                  <input id="lot-qty" type="number" min={1} required value={lotQty} onChange={(e) => setLotQty(e.target.value)} />
                </div>
              </div>
              <button type="submit" className="btn btn-gold" disabled={!lotEventId}>Criar lote</button>
            </form>
          </div>

          <div style={{ display: "grid", gap: "14px" }}>
            {data.events.map((ev) => (
              <div key={ev.id} style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "18px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "12px", marginBottom: "10px" }}>
                  <div>
                    <span className="badge badge-gold">{ev.status}</span>
                    <h3 style={{ fontSize: "26px", margin: "6px 0 2px" }}>{ev.title}</h3>
                    <div style={{ fontSize: "13px", color: "var(--muted)" }}>
                      Capacidade: {ev.totalCapacity} · {ev.startsAt ? formatDateTimeBR(ev.startsAt) : "Data pendente"} · {ev.venueName || "Local pendente"}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "flex-start" }}>
                    <button
                      type="button"
                      className="btn btn-outline"
                      style={{ minHeight: "38px", padding: "6px 12px" }}
                      data-testid={`edit-event-${ev.slug}`}
                      onClick={() => {
                        if (editingEventId === ev.id) {
                          setEditingEventId(null);
                          return;
                        }
                        setEditingEventId(ev.id);
                        setEditEvForm({
                          title: ev.title,
                          description: ev.description,
                          venueName: ev.venueName ?? "",
                          venueAddress: ev.venueAddress ?? "",
                          startsAt: toSaoPauloLocalInput(ev.startsAt),
                          totalCapacity: String(ev.totalCapacity),
                          rulesText: ev.rulesText ?? "",
                          imageUrl: ev.imageUrl ?? "/assets/mascote.jpg",
                          status: ev.status,
                          salesOpen: ev.salesOpen,
                        });
                      }}
                    >
                      {editingEventId === ev.id ? "Fechar edição" : "Editar evento"}
                    </button>
                    {ev.status !== "PUBLISHED" && (
                      <button
                        type="button"
                        className="btn btn-gold"
                        style={{ minHeight: "38px", padding: "6px 12px" }}
                        onClick={() =>
                          runAction(
                            () =>
                              fetch(`/api/admin/events/${ev.id}`, {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ status: "PUBLISHED", salesOpen: true }),
                              }),
                            "Evento publicado."
                          )
                        }
                      >
                        Publicar e abrir vendas
                      </button>
                    )}
                    {ev.status === "PUBLISHED" && (
                      <button
                        type="button"
                        className="btn btn-outline"
                        style={{ minHeight: "38px", padding: "6px 12px" }}
                        onClick={() =>
                          runAction(
                            () =>
                              fetch(`/api/admin/events/${ev.id}`, {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({ salesOpen: !ev.salesOpen }),
                              }),
                            "Estado de vendas atualizado."
                          )
                        }
                      >
                        {ev.salesOpen ? "Pausar vendas" : "Reabrir vendas"}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-danger"
                      style={{ minHeight: "38px", padding: "6px 12px" }}
                      onClick={async () => {
                        if (!window.confirm(`Apagar “${ev.title}”, seus lotes e vínculos de portaria? Essa ação é irreversível.`)) return;
                        const ok = await runAction(
                          () => fetch(`/api/admin/events/${ev.id}`, { method: "DELETE" }),
                          "Evento apagado."
                        );
                        if (ok && editingEventId === ev.id) setEditingEventId(null);
                      }}
                    >
                      Apagar evento
                    </button>
                  </div>
                </div>

                {editingEventId === ev.id && (
                  <form
                    data-testid={`edit-event-form-${ev.slug}`}
                    style={{
                      borderTop: "1px solid var(--border-gold)",
                      paddingTop: "14px",
                      marginTop: "10px",
                      marginBottom: "14px",
                      display: "grid",
                      gap: "10px",
                    }}
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const ok = await runAction(
                        () =>
                          fetch(`/api/admin/events/${ev.id}`, {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              title: editEvForm.title,
                              description: editEvForm.description,
                              venueName: editEvForm.venueName.trim() || null,
                              venueAddress: editEvForm.venueAddress.trim() || null,
                              startsAt: fromSaoPauloLocalInput(editEvForm.startsAt),
                              totalCapacity: Number(editEvForm.totalCapacity) || 0,
                              rulesText: editEvForm.rulesText,
                              imageUrl: editEvForm.imageUrl.trim() || null,
                              status: editEvForm.status,
                              salesOpen: editEvForm.status === "PUBLISHED" ? editEvForm.salesOpen : false,
                            }),
                          }),
                        "Dados do evento atualizados."
                      );
                      if (ok) setEditingEventId(null);
                    }}
                  >
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "10px" }}>
                      <div className="field">
                        <label htmlFor={`edit-ev-title-${ev.id}`}>Título</label>
                        <input
                          id={`edit-ev-title-${ev.id}`}
                          required
                          value={editEvForm.title}
                          onChange={(e) => setEditEvForm((p) => ({ ...p, title: e.target.value }))}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`edit-ev-date-${ev.id}`}>Data e hora (America/Sao_Paulo)</label>
                        <input
                          id={`edit-ev-date-${ev.id}`}
                          type="datetime-local"
                          value={editEvForm.startsAt}
                          onChange={(e) => setEditEvForm((p) => ({ ...p, startsAt: e.target.value }))}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`edit-ev-cap-${ev.id}`}>Capacidade total</label>
                        <input
                          id={`edit-ev-cap-${ev.id}`}
                          type="number"
                          min={0}
                          required
                          value={editEvForm.totalCapacity}
                          onChange={(e) => setEditEvForm((p) => ({ ...p, totalCapacity: e.target.value }))}
                        />
                      </div>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "10px" }}>
                      <div className="field">
                        <label htmlFor={`edit-ev-venue-${ev.id}`}>Local</label>
                        <input
                          id={`edit-ev-venue-${ev.id}`}
                          value={editEvForm.venueName}
                          onChange={(e) => setEditEvForm((p) => ({ ...p, venueName: e.target.value }))}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`edit-ev-addr-${ev.id}`}>Endereço</label>
                        <input
                          id={`edit-ev-addr-${ev.id}`}
                          value={editEvForm.venueAddress}
                          onChange={(e) => setEditEvForm((p) => ({ ...p, venueAddress: e.target.value }))}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`edit-ev-status-${ev.id}`}>Estado</label>
                        <select
                          id={`edit-ev-status-${ev.id}`}
                          value={editEvForm.status}
                          onChange={(e) => setEditEvForm((p) => ({ ...p, status: e.target.value }))}
                        >
                          <option value="DRAFT">Rascunho</option>
                          <option value="PUBLISHED">Publicado</option>
                          <option value="CLOSED">Encerrado</option>
                          <option value="CANCELLED">Cancelado</option>
                        </select>
                      </div>
                    </div>
                    <div className="field">
                      <label htmlFor={`edit-ev-desc-${ev.id}`}>Descrição</label>
                      <textarea
                        id={`edit-ev-desc-${ev.id}`}
                        rows={2}
                        required
                        minLength={10}
                        value={editEvForm.description}
                        onChange={(e) => setEditEvForm((p) => ({ ...p, description: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`edit-ev-img-${ev.id}`}>URL da imagem do evento</label>
                      <input
                        id={`edit-ev-img-${ev.id}`}
                        value={editEvForm.imageUrl}
                        onChange={(e) => setEditEvForm((p) => ({ ...p, imageUrl: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`edit-ev-rules-${ev.id}`}>Regras do evento</label>
                      <textarea
                        id={`edit-ev-rules-${ev.id}`}
                        rows={2}
                        value={editEvForm.rulesText}
                        onChange={(e) => setEditEvForm((p) => ({ ...p, rulesText: e.target.value }))}
                      />
                    </div>
                    <label style={{ display: "flex", gap: "8px", alignItems: "center", fontSize: "13px" }}>
                      <input
                        type="checkbox"
                        checked={editEvForm.salesOpen}
                        onChange={(e) => setEditEvForm((p) => ({ ...p, salesOpen: e.target.checked }))}
                      />
                      Vendas abertas (requer estado Publicado)
                    </label>
                    <div style={{ display: "flex", gap: "8px" }}>
                      <button type="submit" className="btn btn-gold" style={{ minHeight: "38px" }}>
                        Salvar alterações do evento
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline"
                        style={{ minHeight: "38px" }}
                        onClick={() => setEditingEventId(null)}
                      >
                        Cancelar
                      </button>
                    </div>
                  </form>
                )}

                {ev.ticketLots.map((l) => (
                  <div key={l.id} style={{ fontSize: "13px", color: "var(--muted)", borderTop: "1px solid var(--border-dark)", paddingTop: "8px", marginTop: "8px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                      <span>
                        <strong>{l.name}</strong> ({l.active ? "Ativo" : "Inativo"}) —{" "}
                        <span className="tabular">{formatCentsBRL(l.priceCents)}</span> · Total: {l.quantityTotal} · Reservado: {l.quantityReserved} · Vendido: {l.quantitySold} · Máx/pedido: {l.maxPerOrder}
                      </span>
                      <button
                        type="button"
                        className="btn btn-outline"
                        style={{ minHeight: "32px", padding: "4px 10px", fontSize: "12px" }}
                        onClick={() => {
                          if (editingLotId === l.id) {
                            setEditingLotId(null);
                            return;
                          }
                          setEditingLotId(l.id);
                          setEditLotForm({
                            name: l.name,
                            priceReais: (l.priceCents / 100).toFixed(2),
                            quantityTotal: String(l.quantityTotal),
                            maxPerOrder: String(l.maxPerOrder),
                            active: l.active,
                          });
                        }}
                      >
                        {editingLotId === l.id ? "Fechar" : "Editar lote"}
                      </button>
                    </div>

                    {editingLotId === l.id && (
                      <form
                        style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "8px", marginTop: "10px", padding: "10px", background: "rgba(0,0,0,0.28)", border: "1px solid var(--border-gold)" }}
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const priceCents = Math.round(Number(editLotForm.priceReais.replace(",", ".")) * 100);
                          const ok = await runAction(
                            () =>
                              fetch(`/api/admin/lots/${l.id}`, {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  name: editLotForm.name,
                                  priceCents,
                                  quantityTotal: Number(editLotForm.quantityTotal),
                                  maxPerOrder: Number(editLotForm.maxPerOrder),
                                  active: editLotForm.active,
                                }),
                              }),
                            "Lote atualizado."
                          );
                          if (ok) setEditingLotId(null);
                        }}
                      >
                        <div className="field">
                          <label htmlFor={`edit-lot-name-${l.id}`}>Nome do lote</label>
                          <input
                            id={`edit-lot-name-${l.id}`}
                            required
                            value={editLotForm.name}
                            onChange={(e) => setEditLotForm((p) => ({ ...p, name: e.target.value }))}
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={`edit-lot-price-${l.id}`}>Preço (R$)</label>
                          <input
                            id={`edit-lot-price-${l.id}`}
                            required
                            value={editLotForm.priceReais}
                            onChange={(e) => setEditLotForm((p) => ({ ...p, priceReais: e.target.value }))}
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={`edit-lot-qty-${l.id}`}>Quantidade total</label>
                          <input
                            id={`edit-lot-qty-${l.id}`}
                            type="number"
                            min={l.quantityReserved + l.quantitySold}
                            required
                            value={editLotForm.quantityTotal}
                            onChange={(e) => setEditLotForm((p) => ({ ...p, quantityTotal: e.target.value }))}
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={`edit-lot-max-${l.id}`}>Máx/pedido</label>
                          <input
                            id={`edit-lot-max-${l.id}`}
                            type="number"
                            min={1}
                            max={20}
                            required
                            value={editLotForm.maxPerOrder}
                            onChange={(e) => setEditLotForm((p) => ({ ...p, maxPerOrder: e.target.value }))}
                          />
                        </div>
                        <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                          <input
                            type="checkbox"
                            checked={editLotForm.active}
                            onChange={(e) => setEditLotForm((p) => ({ ...p, active: e.target.checked }))}
                          />
                          Ativo
                        </label>
                        <div style={{ display: "flex", alignItems: "flex-end", gap: "6px" }}>
                          <button type="submit" className="btn btn-gold" style={{ minHeight: "36px", padding: "6px 12px" }}>
                            Salvar lote
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "products" && (
        <div style={{ display: "grid", gap: "22px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: "18px" }}>
            <form
              style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "20px", display: "grid", gap: "12px" }}
              onSubmit={async (e) => {
                e.preventDefault();
                const cents = Math.round(Number(prodPriceReais.replace(",", ".")) * 100);
                const ok = await runAction(
                  () =>
                    fetch("/api/admin/products", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        name: prodName,
                        description: prodDesc,
                        images: [prodImgUrl],
                        basePriceCents: cents,
                        status: prodStatus,
                        isConcept: false,
                      }),
                    }),
                  "Produto cadastrado."
                );
                if (ok) {
                  setProdName("");
                  setProdDesc("");
                }
              }}
            >
              <h2 style={{ fontSize: "28px", color: "var(--gold)", marginBottom: "4px" }}>Novo produto</h2>
              <div className="field">
                <label htmlFor="prod-name">Nome do produto</label>
                <input id="prod-name" required value={prodName} onChange={(e) => setProdName(e.target.value)} />
              </div>
              <div className="field">
                <label htmlFor="prod-desc">Descrição</label>
                <textarea id="prod-desc" required minLength={5} rows={2} value={prodDesc} onChange={(e) => setProdDesc(e.target.value)} />
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <div className="field">
                  <label htmlFor="prod-price">Preço base (R$)</label>
                  <input id="prod-price" required value={prodPriceReais} onChange={(e) => setProdPriceReais(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="prod-status">Estado</label>
                  <select id="prod-status" value={prodStatus} onChange={(e) => setProdStatus(e.target.value)}>
                    <option value="ACTIVE">Ativo</option>
                    <option value="DRAFT">Rascunho</option>
                    <option value="INACTIVE">Inativo</option>
                  </select>
                </div>
              </div>
              <div className="field">
                <label htmlFor="prod-img-file">Enviar foto (JPEG/PNG/WEBP até 2 MB)</label>
                <input id="prod-img-file" type="file" accept="image/jpeg,image/png,image/webp" onChange={(e) => handleImageUpload(e.target.files?.[0])} />
                <span style={{ fontSize: "12px", color: "var(--muted)" }}>Imagem atual: {prodImgUrl}</span>
              </div>
              <button type="submit" className="btn btn-gold">Cadastrar produto</button>
            </form>

            <form
              style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "20px", display: "grid", gap: "12px" }}
              onSubmit={async (e) => {
                e.preventDefault();
                const cents = Math.round(Number(varPriceReais.replace(",", ".")) * 100);
                const ok = await runAction(
                  () =>
                    fetch(`/api/admin/products/${varProdId}/variants`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({
                        sku: varSku,
                        label: varLabel,
                        priceCents: cents,
                        stockAvailable: Number(varStock) || 0,
                      }),
                    }),
                  "Variante criada."
                );
                if (ok) setVarSku("");
              }}
            >
              <h2 style={{ fontSize: "28px", color: "var(--gold)", marginBottom: "4px" }}>Adicionar variante</h2>
              <div className="field">
                <label htmlFor="var-prod">Produto</label>
                <select id="var-prod" value={varProdId} onChange={(e) => setVarProdId(e.target.value)}>
                  {data.products.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <div className="field">
                  <label htmlFor="var-sku">Código (SKU)</label>
                  <input id="var-sku" required value={varSku} onChange={(e) => setVarSku(e.target.value)} placeholder="DEL-CAM-M" />
                </div>
                <div className="field">
                  <label htmlFor="var-label">Variante (cor / tam.)</label>
                  <input id="var-label" required value={varLabel} onChange={(e) => setVarLabel(e.target.value)} />
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px" }}>
                <div className="field">
                  <label htmlFor="var-price">Preço (R$)</label>
                  <input id="var-price" required value={varPriceReais} onChange={(e) => setVarPriceReais(e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="var-stock">Estoque inicial</label>
                  <input id="var-stock" type="number" min={0} required value={varStock} onChange={(e) => setVarStock(e.target.value)} />
                </div>
              </div>
              <button type="submit" className="btn btn-gold" disabled={!varProdId}>Adicionar variante</button>
            </form>
          </div>

          <div style={{ display: "grid", gap: "14px" }}>
            {data.products.map((p) => {
              const firstImg = Array.isArray(p.imagesJson) && typeof p.imagesJson[0] === "string"
                ? p.imagesJson[0]
                : "/assets/escudo.jpg";
              return (
              <div key={p.id} style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "18px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "10px", alignItems: "flex-start" }}>
                  <div>
                    <span className="badge badge-gold">{p.isConcept ? "CONCEITO" : p.status}</span>
                    <h3 style={{ fontSize: "26px", margin: "6px 0" }}>{p.name}</h3>
                    <div style={{ fontSize: "13px", color: "var(--muted)" }}>
                      Preço base: <strong className="tabular">{formatCentsBRL(p.basePriceCents)}</strong> · {p.description}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-outline"
                    style={{ minHeight: "38px", padding: "6px 12px" }}
                    data-testid={`edit-product-${p.name}`}
                    onClick={() => {
                      if (editingProdId === p.id) {
                        setEditingProdId(null);
                        return;
                      }
                      setEditingProdId(p.id);
                      setEditProdForm({
                        name: p.name,
                        description: p.description,
                        basePriceReais:
                          p.basePriceCents !== null ? (p.basePriceCents / 100).toFixed(2) : "",
                        syncVariantsPrice: true,
                        status: p.status,
                        isConcept: p.isConcept,
                        imageUrl: firstImg,
                      });
                    }}
                  >
                    {editingProdId === p.id ? "Fechar edição" : "Editar produto"}
                  </button>
                </div>

                {editingProdId === p.id && (
                  <form
                    data-testid={`edit-product-form-${p.id}`}
                    style={{
                      borderTop: "1px solid var(--border-gold)",
                      paddingTop: "14px",
                      marginTop: "12px",
                      marginBottom: "14px",
                      display: "grid",
                      gap: "10px",
                    }}
                    onSubmit={async (e) => {
                      e.preventDefault();
                      const cents = editProdForm.basePriceReais.trim()
                        ? Math.round(Number(editProdForm.basePriceReais.replace(",", ".")) * 100)
                        : null;
                      const ok = await runAction(
                        () =>
                          fetch(`/api/admin/products/${p.id}`, {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              name: editProdForm.name,
                              description: editProdForm.description,
                              basePriceCents: cents,
                              syncVariantsPrice: editProdForm.syncVariantsPrice,
                              status: editProdForm.status,
                              isConcept: editProdForm.isConcept,
                              images: [editProdForm.imageUrl],
                            }),
                          }),
                        "Produto atualizado com sucesso."
                      );
                      if (ok) setEditingProdId(null);
                    }}
                  >
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "10px" }}>
                      <div className="field">
                        <label htmlFor={`edit-prod-name-${p.id}`}>Nome do produto</label>
                        <input
                          id={`edit-prod-name-${p.id}`}
                          required
                          value={editProdForm.name}
                          onChange={(e) => setEditProdForm((prev) => ({ ...prev, name: e.target.value }))}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`edit-prod-price-${p.id}`}>Preço base (R$)</label>
                        <input
                          id={`edit-prod-price-${p.id}`}
                          value={editProdForm.basePriceReais}
                          onChange={(e) => setEditProdForm((prev) => ({ ...prev, basePriceReais: e.target.value }))}
                          placeholder="Ex.: 129.90"
                        />
                      </div>
                      <div className="field">
                        <label htmlFor={`edit-prod-status-${p.id}`}>Estado</label>
                        <select
                          id={`edit-prod-status-${p.id}`}
                          value={editProdForm.status}
                          onChange={(e) => setEditProdForm((prev) => ({ ...prev, status: e.target.value }))}
                        >
                          <option value="ACTIVE">Ativo</option>
                          <option value="DRAFT">Rascunho</option>
                          <option value="INACTIVE">Inativo</option>
                          <option value="OUT_OF_STOCK">Esgotado</option>
                        </select>
                      </div>
                    </div>
                    <div className="field">
                      <label htmlFor={`edit-prod-desc-${p.id}`}>Descrição</label>
                      <textarea
                        id={`edit-prod-desc-${p.id}`}
                        rows={2}
                        required
                        minLength={5}
                        value={editProdForm.description}
                        onChange={(e) => setEditProdForm((prev) => ({ ...prev, description: e.target.value }))}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor={`edit-prod-img-${p.id}`}>Foto (URL ou enviar nova JPEG/PNG/WEBP até 2 MB)</label>
                      <input
                        id={`edit-prod-img-${p.id}`}
                        value={editProdForm.imageUrl}
                        onChange={(e) => setEditProdForm((prev) => ({ ...prev, imageUrl: e.target.value }))}
                      />
                      <input
                        aria-label={`Enviar nova foto para ${p.name}`}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const fd = new FormData();
                          fd.append("file", file);
                          const res = await fetch("/api/admin/uploads", { method: "POST", body: fd });
                          const json = await res.json();
                          if (res.ok && json.url) {
                            setEditProdForm((prev) => ({ ...prev, imageUrl: json.url }));
                            setMessage("Nova imagem validada para este produto.");
                          } else {
                            setError(json.error || "Falha no upload.");
                          }
                        }}
                      />
                    </div>
                    <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", fontSize: "13px" }}>
                      <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                        <input
                          type="checkbox"
                          checked={editProdForm.syncVariantsPrice}
                          onChange={(e) => setEditProdForm((prev) => ({ ...prev, syncVariantsPrice: e.target.checked }))}
                        />
                        Aplicar novo preço base às variantes existentes
                      </label>
                      <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                        <input
                          type="checkbox"
                          checked={editProdForm.isConcept}
                          onChange={(e) => setEditProdForm((prev) => ({ ...prev, isConcept: e.target.checked }))}
                        />
                        Manter como conceito (sem venda)
                      </label>
                    </div>
                    <div style={{ display: "flex", gap: "8px" }}>
                      <button type="submit" className="btn btn-gold" style={{ minHeight: "38px" }}>
                        Salvar produto
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline"
                        style={{ minHeight: "38px" }}
                        onClick={() => setEditingProdId(null)}
                      >
                        Cancelar
                      </button>
                    </div>
                  </form>
                )}

                {p.variants.map((v) => (
                  <div
                    key={v.id}
                    style={{
                      borderTop: "1px solid var(--border-dark)",
                      paddingTop: "10px",
                      marginTop: "10px",
                      fontSize: "13px",
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
                      <div>
                        <strong>{v.sku}</strong> ({v.label}) {v.active ? "" : "[INATIVA]"} ·{" "}
                        <span className="tabular">{formatCentsBRL(v.priceCents)}</span> ·{" "}
                        <span className="tabular">Disponível: <strong>{v.stockAvailable}</strong> · Reservado: {v.stockReserved}</span>
                      </div>
                      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                        <button
                          type="button"
                          className="btn btn-outline"
                          style={{ minHeight: "34px", padding: "4px 10px", fontSize: "12px" }}
                          onClick={() => {
                            if (editingVarId === v.id) {
                              setEditingVarId(null);
                              return;
                            }
                            setEditingVarId(v.id);
                            setEditVarForm({
                              sku: v.sku,
                              label: v.label,
                              size: v.size ?? "",
                              color: v.color ?? "",
                              priceReais: (v.priceCents / 100).toFixed(2),
                              active: v.active,
                            });
                          }}
                        >
                          {editingVarId === v.id ? "Fechar" : "Editar variante"}
                        </button>
                        <input
                          aria-label={`Delta estoque ${v.sku}`}
                          placeholder="+/- qtd"
                          style={{ width: "80px", padding: "6px", background: "#100e0f", color: "#f2eee5", border: "1px solid var(--border-gold)" }}
                          value={stockDelta[v.id] ?? ""}
                          onChange={(e) => setStockDelta((prev) => ({ ...prev, [v.id]: e.target.value }))}
                        />
                        <input
                          aria-label={`Motivo ajuste ${v.sku}`}
                          placeholder="Motivo obrigatório"
                          style={{ width: "170px", padding: "6px", background: "#100e0f", color: "#f2eee5", border: "1px solid var(--border-gold)" }}
                          value={stockReason[v.id] ?? ""}
                          onChange={(e) => setStockReason((prev) => ({ ...prev, [v.id]: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="btn btn-outline"
                          style={{ minHeight: "36px", padding: "6px 10px" }}
                          onClick={() =>
                            runAction(
                              () =>
                                fetch(`/api/admin/variants/${v.id}/stock`, {
                                  method: "POST",
                                  headers: { "Content-Type": "application/json" },
                                  body: JSON.stringify({
                                    deltaAvailable: Number(stockDelta[v.id]),
                                    reason: stockReason[v.id] || "",
                                  }),
                                }),
                              "Estoque ajustado com registro de auditoria."
                            )
                          }
                        >
                          Ajustar
                        </button>
                      </div>
                    </div>

                    {editingVarId === v.id && (
                      <form
                        style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: "8px", marginTop: "10px", padding: "10px", background: "rgba(0,0,0,0.28)", border: "1px solid var(--border-gold)" }}
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const cents = Math.round(Number(editVarForm.priceReais.replace(",", ".")) * 100);
                          const ok = await runAction(
                            () =>
                              fetch(`/api/admin/variants/${v.id}`, {
                                method: "PATCH",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  sku: editVarForm.sku,
                                  label: editVarForm.label,
                                  size: editVarForm.size.trim() || null,
                                  color: editVarForm.color.trim() || null,
                                  priceCents: cents,
                                  active: editVarForm.active,
                                }),
                              }),
                            "Variante atualizada."
                          );
                          if (ok) setEditingVarId(null);
                        }}
                      >
                        <div className="field">
                          <label htmlFor={`edit-var-sku-${v.id}`}>SKU</label>
                          <input
                            id={`edit-var-sku-${v.id}`}
                            required
                            value={editVarForm.sku}
                            onChange={(e) => setEditVarForm((prev) => ({ ...prev, sku: e.target.value }))}
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={`edit-var-label-${v.id}`}>Variante</label>
                          <input
                            id={`edit-var-label-${v.id}`}
                            required
                            value={editVarForm.label}
                            onChange={(e) => setEditVarForm((prev) => ({ ...prev, label: e.target.value }))}
                          />
                        </div>
                        <div className="field">
                          <label htmlFor={`edit-var-price-${v.id}`}>Preço (R$)</label>
                          <input
                            id={`edit-var-price-${v.id}`}
                            required
                            value={editVarForm.priceReais}
                            onChange={(e) => setEditVarForm((prev) => ({ ...prev, priceReais: e.target.value }))}
                          />
                        </div>
                        <label style={{ display: "flex", gap: "6px", alignItems: "center" }}>
                          <input
                            type="checkbox"
                            checked={editVarForm.active}
                            onChange={(e) => setEditVarForm((prev) => ({ ...prev, active: e.target.checked }))}
                          />
                          Ativa
                        </label>
                        <div style={{ display: "flex", alignItems: "flex-end" }}>
                          <button type="submit" className="btn btn-gold" style={{ minHeight: "36px", padding: "6px 12px" }}>
                            Salvar variante
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                ))}
              </div>
            );
            })}
          </div>
        </div>
      )}

      {tab === "orders" && (
        <div style={{ display: "grid", gap: "20px" }}>
          <h2 style={{ fontSize: "28px", color: "var(--gold)", marginBottom: 0 }}>Pedidos recentes</h2>
          {data.orders.map((o) => (
            <div key={o.id} style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "16px", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
              <div>
                <span className="badge badge-gold">{o.status}</span>{" "}
                <strong style={{ marginLeft: "8px" }}>{o.code}</strong> ({o.orderType}) — {o.buyerNameSnapshot} ({o.buyerEmailSnapshot})
                <div style={{ fontSize: "12px", color: "var(--muted)", marginTop: "4px" }}>
                  {formatDateTimeBR(o.createdAt)} · Total: <strong className="tabular">{formatCentsBRL(o.totalCents)}</strong>
                </div>
              </div>
              {o.status === "NEEDS_RECONCILIATION" && (
                <button
                  type="button"
                  className="btn btn-danger"
                  style={{ minHeight: "38px" }}
                  onClick={() =>
                    runAction(
                      () =>
                        fetch(`/api/admin/orders/${o.id}/reconcile`, {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            action: "REFUND_LATE_PAYMENT",
                            note: "Estorno administrativo de pagamento tardio após expiração de reserva",
                          }),
                        }),
                      "Estorno de reconciliação processado."
                    )
                  }
                >
                  Estornar pagamento tardio
                </button>
              )}
            </div>
          ))}

          {data.duplicatePayments.length > 0 && (
            <>
              <h2 style={{ fontSize: "28px", color: "var(--gold)", marginTop: "12px", marginBottom: 0 }}>
                Cobranças Pix pagas em dobro
              </h2>
              {data.duplicatePayments.map((dup) => (
                <div key={dup.paymentAttemptId} style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "16px", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
                  <div>
                    <strong>Pedido {dup.orderCode}</strong> — {dup.buyerName}
                    <div style={{ fontSize: "12px", color: "var(--muted)", marginTop: "4px" }}>
                      Segunda cobrança aprovada em {formatDateTimeBR(dup.approvedAt)} ·{" "}
                      <strong className="tabular">{formatCentsBRL(dup.amountCents)}</strong>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-danger"
                    style={{ minHeight: "38px" }}
                    onClick={() =>
                      runAction(
                        () =>
                          fetch(`/api/admin/orders/${dup.orderId}/reconcile`, {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              action: "REFUND_DUPLICATE_PAYMENT",
                              paymentAttemptId: dup.paymentAttemptId,
                              note: "Estorno de cobrança Pix paga em duplicidade",
                            }),
                          }),
                        "Estorno da cobrança duplicada processado."
                      )
                    }
                  >
                    Estornar cobrança duplicada
                  </button>
                </div>
              ))}
            </>
          )}

          <h2 style={{ fontSize: "28px", color: "var(--gold)", marginTop: "12px", marginBottom: 0 }}>Entregas em Araxá/MG</h2>
          {data.deliveries.map((d) => (
            <div key={d.id} style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "16px", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "12px", alignItems: "center" }}>
              <div>
                <strong>Pedido {d.order.code}</strong> — {d.recipientName} ({d.street}, {d.number}, {d.neighborhood}, {d.city}/{d.state})
              </div>
              <select
                aria-label={`Status entrega ${d.order.code}`}
                value={d.status}
                style={{ padding: "8px", background: "#100e0f", color: "#f2eee5", border: "1px solid var(--border-gold)" }}
                onChange={(e) =>
                  runAction(
                    () =>
                      fetch(`/api/admin/deliveries/${d.id}`, {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ status: e.target.value }),
                      }),
                    "Status de entrega atualizado."
                  )
                }
              >
                <option value="AWAITING_PREPARATION">Aguardando preparação</option>
                <option value="PREPARING">Em preparação</option>
                <option value="OUT_FOR_DELIVERY">Saiu para entrega</option>
                <option value="DELIVERED">Entregue</option>
                <option value="CANCELLED">Cancelada</option>
              </select>
            </div>
          ))}
        </div>
      )}

      {tab === "cancellations" && (
        <div style={{ display: "grid", gap: "16px" }}>
          {data.cancellations.length === 0 ? (
            <div className="alert">Nenhuma solicitação de cancelamento no momento.</div>
          ) : (
            data.cancellations.map((c) => (
              <div key={c.id} style={{ background: "#171214", border: "1px solid var(--border-gold)", padding: "18px", display: "grid", gap: "10px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
                  <strong>Pedido {c.order.code} ({formatCentsBRL(c.order.totalCents)})</strong>
                  <span className="badge badge-gold">{c.status}</span>
                </div>
                <p style={{ marginBottom: 0, fontSize: "13px", color: "var(--muted)" }}>Motivo do comprador: {c.reason}</p>
                {c.status === "APPROVED" &&
                  !c.refunds.some((r) => r.status === "APPROVED" || r.status === "PROCESSING") && (
                    <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center" }}>
                      <span style={{ fontSize: "13px" }}>O reembolso não foi confirmado.</span>
                      <button
                        type="button"
                        className="btn btn-gold"
                        style={{ minHeight: "38px" }}
                        onClick={() =>
                          runAction(
                            () =>
                              fetch(`/api/admin/cancellations/${c.id}/decide`, {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  decision: "APPROVE_WITH_REFUND",
                                  adminDecisionNote: "Nova tentativa de reembolso pelo painel administrativo",
                                }),
                              }),
                            "Reembolso enviado."
                          )
                        }
                      >
                        Tentar reembolso de novo
                      </button>
                    </div>
                  )}
                {c.status === "REQUESTED" && (
                  <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn btn-gold"
                      style={{ minHeight: "38px" }}
                      onClick={() =>
                        runAction(
                          () =>
                            fetch(`/api/admin/cancellations/${c.id}/decide`, {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                decision: "APPROVE_WITH_REFUND",
                                adminDecisionNote: "Aprovado pelo painel administrativo",
                              }),
                            }),
                          "Cancelamento aprovado e reembolso enviado."
                        )
                      }
                    >
                      Aprovar e reembolsar
                    </button>
                    <button
                      type="button"
                      className="btn btn-outline"
                      style={{ minHeight: "38px" }}
                      onClick={() =>
                        runAction(
                          () =>
                            fetch(`/api/admin/cancellations/${c.id}/decide`, {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                decision: "REJECT",
                                adminDecisionNote: "Solicitação recusada após análise",
                              }),
                            }),
                          "Cancelamento recusado."
                        )
                      }
                    >
                      Recusar
                    </button>
                  </div>
                )}
                {c.physicalReturnRequired && (
                  <div style={{ borderTop: "1px solid var(--border-dark)", paddingTop: "10px", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
                    <span style={{ fontSize: "13px" }}>
                      Devolução física do produto: <strong>{c.physicalReturnStatus}</strong>
                    </span>
                    {c.physicalReturnStatus !== "RESTOCKED" && (
                      <button
                        type="button"
                        className="btn btn-outline"
                        style={{ minHeight: "36px" }}
                        onClick={() =>
                          runAction(
                            () =>
                              fetch(`/api/admin/cancellations/${c.id}/return`, {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  action: "RESTOCKED",
                                  notes: "Item devolvido em boas condições e reintegrado ao estoque",
                                }),
                              }),
                            "Devolução física confirmada e reintegrada ao estoque."
                          )
                        }
                      >
                        Confirmar devolução física no estoque
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {tab === "support" && (
        <div style={{ display: "grid", gap: "16px" }}>
          {data.supportTickets.map((st) => (
            <div key={st.id} style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "18px", display: "grid", gap: "10px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
                <strong>{st.protocol} — {st.subject}</strong>
                <span className="badge badge-gold">{st.status}</span>
              </div>
              <div style={{ fontSize: "12px", color: "var(--muted)" }}>
                Solicitante: {st.requesterName} ({st.requesterEmail})
              </div>
              {st.messages.map((msg) => (
                <div key={msg.id} style={{ fontSize: "13px" }}>
                  <strong style={{ color: msg.senderRole === "ADMIN" ? "var(--gold)" : "var(--cream)" }}>
                    {msg.senderRole}:
                  </strong>{" "}
                  {msg.body}
                </div>
              ))}
              <div style={{ display: "flex", gap: "8px" }}>
                <input
                  aria-label={`Responder chamado ${st.protocol}`}
                  placeholder="Responder ao comprador..."
                  value={supReply[st.id] ?? ""}
                  onChange={(e) => setSupReply((prev) => ({ ...prev, [st.id]: e.target.value }))}
                  style={{ flex: 1, padding: "8px", background: "#100e0f", color: "#f2eee5", border: "1px solid var(--border-gold)" }}
                />
                <button
                  type="button"
                  className="btn btn-gold"
                  style={{ minHeight: "38px" }}
                  onClick={() =>
                    runAction(
                      () =>
                        fetch(`/api/support/${st.id}/messages`, {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            body: supReply[st.id] || "",
                            nextStatus: "WAITING_BUYER",
                          }),
                        }),
                      "Resposta enviada."
                    ).then((ok) => {
                      if (ok) setSupReply((prev) => ({ ...prev, [st.id]: "" }));
                    })
                  }
                >
                  Responder
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "settings" && <PaymentStatusCard />}

      {tab === "settings" && (
        <form
          style={{ background: "#171214", border: "1px solid var(--border-gold)", padding: "22px", display: "grid", gap: "14px" }}
          onSubmit={async (e) => {
            e.preventDefault();
            const feeCents = setDeliveryFeeReais.trim()
              ? Math.round(Number(setDeliveryFeeReais.replace(",", ".")) * 100)
              : null;
            await runAction(
              () =>
                fetch("/api/admin/settings", {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    instagramHandle: setInstagram,
                    officialEmail: setEmail.trim() || null,
                    aboutSummary: setAbout,
                    aboutHistory: setHistory,
                    deliveryFeeCents: feeCents,
                    deliveryDeadlineText: setDeliveryDeadline.trim() || null,
                    deliveryConfigReady: setDeliveryReady,
                    salesEnabled: setSalesEnabled,
                    receivingAccountSummary: setReceivingSummary,
                  }),
                }),
              "Configurações salvas."
            );
          }}
        >
          <h2 style={{ fontSize: "28px", color: "var(--gold)", marginBottom: "4px" }}>
            Conteúdo institucional, entrega e vendas
          </h2>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
            <div className="field">
              <label htmlFor="set-ig">Instagram oficial</label>
              <input id="set-ig" value={setInstagram} onChange={(e) => setSetInstagram(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="set-email">E-mail oficial (opcional)</label>
              <input id="set-email" type="email" value={setEmail} onChange={(e) => setSetEmail(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="set-about">Resumo institucional</label>
            <textarea id="set-about" rows={3} value={setAbout} onChange={(e) => setSetAbout(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="set-history">História institucional</label>
            <textarea id="set-history" rows={3} value={setHistory} onChange={(e) => setSetHistory(e.target.value)} />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px" }}>
            <div className="field">
              <label htmlFor="set-fee">Taxa de entrega Araxá/MG (R$)</label>
              <input id="set-fee" value={setDeliveryFeeReais} onChange={(e) => setSetDeliveryFeeReais(e.target.value)} placeholder="Ex.: 10.00" />
            </div>
            <div className="field">
              <label htmlFor="set-deadline">Prazo de entrega</label>
              <input id="set-deadline" value={setDeliveryDeadline} onChange={(e) => setSetDeliveryDeadline(e.target.value)} placeholder="Ex.: Até 3 dias úteis" />
            </div>
          </div>
          <div className="field">
            <label htmlFor="set-rec">Situação da conta recebedora</label>
            <input id="set-rec" value={setReceivingSummary} onChange={(e) => setSetReceivingSummary(e.target.value)} />
          </div>
          <label style={{ display: "flex", gap: "8px", alignItems: "center", fontSize: "14px" }}>
            <input type="checkbox" checked={setDeliveryReady} onChange={(e) => setSetDeliveryReady(e.target.checked)} />
            Entrega em Araxá/MG revisada e liberada para checkout da loja
          </label>
          <label style={{ display: "flex", gap: "8px", alignItems: "center", fontSize: "14px" }}>
            <input type="checkbox" checked={setSalesEnabled} onChange={(e) => setSetSalesEnabled(e.target.checked)} />
            Vendas liberadas em produção (exige conta recebedora configurada no servidor)
          </label>
          <div>
            <button type="submit" className="btn btn-gold">Salvar configurações</button>
          </div>
        </form>
      )}

      {tab === "audit" && (
        <div style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "20px", display: "grid", gap: "8px", fontSize: "13px" }}>
          {data.auditLogs.map((log) => (
            <div key={log.id} style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "8px", borderBottom: "1px solid var(--border-dark)", paddingBottom: "8px" }}>
              <span>
                <strong>{log.action}</strong> — {log.summary}
              </span>
              <span style={{ color: "var(--muted)" }}>
                {formatDateTimeBR(log.createdAt)} · {log.actor ? `${log.actor.name} (${log.actor.role})` : "Sistema"}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
