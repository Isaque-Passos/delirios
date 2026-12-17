"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { formatCentsBRL, formatDateTimeBR } from "@/lib/format";

interface BuyerOrder {
  id: string;
  code: string;
  orderType: "TICKET" | "PRODUCT";
  status: string;
  totalCents: number;
  createdAt: string;
  event: { title: string } | null;
  items: Array<{ id: string; titleSnapshot: string; variantSnapshot: string | null; quantity: number }>;
  tickets: Array<{
    id: string;
    code: string;
    status: string;
    lotName: string;
    usedAt: string | null;
    qrDataUrl: string;
  }>;
  delivery: { status: string; estimatedDeadlineText: string; city: string; state: string } | null;
  cancellations: Array<{ id: string; status: string; reason: string; adminDecisionNote: string | null }>;
  refunds: Array<{ id: string; status: string; amountCents: number }>;
}

interface BuyerSupportTicket {
  id: string;
  protocol: string;
  subject: string;
  status: string;
  order: { code: string } | null;
  messages: Array<{ id: string; senderRole: string; body: string; createdAt: string }>;
}

export function BuyerAccountClient({ userName, userEmail, userRole }: { userName: string; userEmail: string; userRole: string }) {
  const router = useRouter();
  const [orders, setOrders] = useState<BuyerOrder[]>([]);
  const [supportTickets, setSupportTickets] = useState<BuyerSupportTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [cancelOrderId, setCancelOrderId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [replyText, setReplyText] = useState<Record<string, string>>({});
  const [newPassword, setNewPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [privacyInfo, setPrivacyInfo] = useState<{
    privacyAcceptedAt: string | null;
    hasPassword: boolean;
    canSelfDelete: boolean;
    deletionBlockers: string[];
  } | null>(null);
  const [showDelete, setShowDelete] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [deletePassword, setDeletePassword] = useState("");
  const [deleting, setDeleting] = useState(false);

  const loadData = useCallback(async () => {
    try {
      const res = await fetch("/api/buyer/orders", { cache: "no-store" });
      if (res.status === 401) {
        router.push("/entrar");
        return;
      }
      const data = await res.json();
      setOrders(data.orders ?? []);
      setSupportTickets(data.supportTickets ?? []);
      const privacyRes = await fetch("/api/buyer/privacy", { cache: "no-store" });
      if (privacyRes.ok) setPrivacyInfo(await privacyRes.json());
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleLogout() {
    await fetch("/api/auth/session", { method: "POST" });
    router.push("/");
    router.refresh();
  }

  async function submitCancellation(e: React.FormEvent) {
    e.preventDefault();
    if (!cancelOrderId) return;
    setError(null);
    setFeedback(null);
    const res = await fetch("/api/buyer/cancellations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId: cancelOrderId, reason: cancelReason }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || "Não foi possível registrar solicitação.");
      return;
    }
    setCancelOrderId(null);
    setCancelReason("");
    setFeedback("Solicitação de cancelamento registrada e enviada para análise da organização.");
    await loadData();
  }

  async function submitSupportReply(ticketId: string) {
    const body = replyText[ticketId]?.trim();
    if (!body) return;
    setError(null);
    const res = await fetch(`/api/support/${ticketId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || "Erro ao enviar resposta.");
      return;
    }
    setReplyText((prev) => ({ ...prev, [ticketId]: "" }));
    await loadData();
  }

  async function submitPasswordUpdate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    const res = await fetch("/api/auth/password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        currentPassword: currentPassword || undefined,
        newPassword,
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || "Não foi possível salvar a senha.");
      return;
    }
    setCurrentPassword("");
    setNewPassword("");
    setFeedback("Senha atualizada com segurança.");
  }

  async function submitAccountDeletion(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setFeedback(null);
    setDeleting(true);
    try {
      const res = await fetch("/api/buyer/privacy/delete-account", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: deleteConfirm.trim(), password: deletePassword || undefined }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Não foi possível excluir a conta.");
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      setError("Falha de conexão ao excluir a conta.");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: "28px" }}>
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
          <span className="badge badge-gold">Área do comprador ({userRole})</span>
          <h1 style={{ fontSize: "42px", margin: "10px 0 4px" }}>{userName}</h1>
          <p style={{ color: "var(--muted)", marginBottom: 0 }}>{userEmail}</p>
        </div>

        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
          <Link href="/suporte" className="btn btn-outline">
            Abrir novo chamado ↗
          </Link>
          <button type="button" className="btn btn-outline" onClick={handleLogout}>
            Sair
          </button>
        </div>
      </div>

      {feedback && (
        <div role="status" className="alert alert-ok">
          {feedback}
        </div>
      )}
      {error && (
        <div role="alert" className="alert alert-error">
          {error}
        </div>
      )}

      <div>
        <h2 style={{ fontSize: "34px", color: "var(--gold)", marginBottom: "14px" }}>
          Meus pedidos e ingressos
        </h2>
        {loading ? (
          <p>Carregando pedidos...</p>
        ) : orders.length === 0 ? (
          <div className="alert">
            Você ainda não realizou pedidos com este e-mail.{" "}
            <Link href="/eventos" style={{ textDecoration: "underline", fontWeight: 700 }}>
              Ver eventos
            </Link>{" "}
            ou{" "}
            <Link href="/loja" style={{ textDecoration: "underline", fontWeight: 700 }}>
              visitar loja
            </Link>
            .
          </div>
        ) : (
          <div style={{ display: "grid", gap: "18px" }}>
            {orders.map((order) => (
              <article
                key={order.id}
                style={{
                  background: "#171214",
                  border: "1px solid var(--border-dark)",
                  padding: "22px",
                  display: "grid",
                  gap: "14px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
                  <div>
                    <span className="badge badge-gold">{order.status}</span>
                    <h3 style={{ fontSize: "28px", margin: "8px 0 4px" }}>
                      Pedido {order.code} ({order.orderType === "TICKET" ? "Ingressos" : "Loja"})
                    </h3>
                    <div style={{ fontSize: "13px", color: "var(--muted)" }}>
                      Criado em {formatDateTimeBR(order.createdAt)} · Total:{" "}
                      <strong className="tabular" style={{ color: "var(--gold)" }}>
                        {formatCentsBRL(order.totalCents)}
                      </strong>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "10px", alignItems: "flex-start", flexWrap: "wrap" }}>
                    <Link href={`/pedidos/${order.id}`} className="btn btn-gold">
                      Ver detalhes / Pix / QR ↗
                    </Link>
                    {(order.status === "PAID" || order.status === "NEEDS_RECONCILIATION") &&
                      order.cancellations.length === 0 && (
                        <button
                          type="button"
                          className="btn btn-outline"
                          onClick={() => setCancelOrderId(order.id)}
                        >
                          Solicitar cancelamento
                        </button>
                      )}
                  </div>
                </div>

                <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "14px", color: "var(--muted)" }}>
                  {order.items.map((item) => (
                    <li key={item.id}>
                      {item.quantity}x {item.titleSnapshot}
                      {item.variantSnapshot ? ` (${item.variantSnapshot})` : ""}
                    </li>
                  ))}
                </ul>

                {order.delivery && (
                  <div style={{ fontSize: "13px", color: "var(--gold)" }}>
                    Entrega em {order.delivery.city}/{order.delivery.state}: <strong>{order.delivery.status}</strong> ({order.delivery.estimatedDeadlineText})
                  </div>
                )}

                {order.cancellations.length > 0 && (
                  <div className="alert">
                    <strong>Cancelamento ({order.cancellations[0].status}):</strong> {order.cancellations[0].reason}
                    {order.cancellations[0].adminDecisionNote && (
                      <div>Resposta: {order.cancellations[0].adminDecisionNote}</div>
                    )}
                  </div>
                )}

                {order.tickets.length > 0 && (
                  <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
                    {order.tickets.map((t) => (
                      <div
                        key={t.id}
                        style={{
                          background: "var(--cream)",
                          color: "var(--ink)",
                          padding: "12px",
                          display: "flex",
                          alignItems: "center",
                          gap: "12px",
                        }}
                      >
                        <img src={t.qrDataUrl} alt={`QR ${t.code}`} style={{ width: "84px", height: "84px" }} />
                        <div style={{ fontSize: "12px" }}>
                          <strong className="tabular">{t.code}</strong>
                          <div>{t.lotName}</div>
                          <div>Status: {t.status}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </div>

      {cancelOrderId && (
        <form
          onSubmit={submitCancellation}
          style={{
            background: "#2d0b17",
            border: "1px solid var(--gold)",
            padding: "22px",
            display: "grid",
            gap: "12px",
          }}
        >
          <h3 style={{ fontSize: "28px", marginBottom: 0 }}>Solicitar cancelamento do pedido</h3>
          <p style={{ fontSize: "13px", color: "var(--muted)", marginBottom: 0 }}>
            Sua solicitação será analisada pela diretoria antes de qualquer reembolso.
          </p>
          <div className="field">
            <label htmlFor="cancel-reason">Motivo</label>
            <textarea
              id="cancel-reason"
              rows={3}
              required
              minLength={5}
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
            />
          </div>
          <div style={{ display: "flex", gap: "10px" }}>
            <button type="submit" className="btn btn-gold">
              Enviar solicitação
            </button>
            <button type="button" className="btn btn-outline" onClick={() => setCancelOrderId(null)}>
              Fechar
            </button>
          </div>
        </form>
      )}

      <div>
        <h2 style={{ fontSize: "34px", color: "var(--gold)", marginBottom: "14px" }}>
          Meus chamados de suporte
        </h2>
        {supportTickets.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>Nenhum chamado registrado.</p>
        ) : (
          <div style={{ display: "grid", gap: "16px" }}>
            {supportTickets.map((st) => (
              <article
                key={st.id}
                style={{
                  background: "#171214",
                  border: "1px solid var(--border-dark)",
                  padding: "20px",
                  display: "grid",
                  gap: "10px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" }}>
                  <strong>
                    {st.protocol} — {st.subject}
                  </strong>
                  <span className="badge badge-gold">{st.status}</span>
                </div>
                {st.order && (
                  <span style={{ fontSize: "12px", color: "var(--muted)" }}>Pedido: {st.order.code}</span>
                )}
                <div style={{ display: "grid", gap: "8px", borderTop: "1px solid var(--border-dark)", paddingTop: "10px" }}>
                  {st.messages.map((m) => (
                    <div key={m.id} style={{ fontSize: "13px" }}>
                      <strong style={{ color: m.senderRole === "ADMIN" ? "var(--gold)" : "var(--cream)" }}>
                        {m.senderRole === "ADMIN" ? "Atendimento Delírio" : "Você"}:
                      </strong>{" "}
                      {m.body}
                    </div>
                  ))}
                </div>
                <div style={{ display: "flex", gap: "8px", marginTop: "6px" }}>
                  <input
                    aria-label={`Responder chamado ${st.protocol}`}
                    placeholder="Escrever nova mensagem..."
                    value={replyText[st.id] ?? ""}
                    onChange={(e) => setReplyText((prev) => ({ ...prev, [st.id]: e.target.value }))}
                    style={{
                      flex: 1,
                      minHeight: "40px",
                      padding: "8px 10px",
                      background: "rgba(16,14,15,.65)",
                      color: "var(--cream)",
                      border: "1px solid var(--border-gold)",
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-gold"
                    style={{ minHeight: "40px" }}
                    onClick={() => submitSupportReply(st.id)}
                  >
                    Responder
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      <form
        onSubmit={submitPasswordUpdate}
        style={{
          background: "#171214",
          border: "1px solid var(--border-dark)",
          padding: "22px",
          display: "grid",
          gap: "12px",
        }}
      >
        <h2 style={{ fontSize: "28px", color: "var(--gold)", marginBottom: 0 }}>
          Definir ou alterar senha
        </h2>
        <p style={{ fontSize: "13px", color: "var(--muted)", marginBottom: 0 }}>
          Caso tenha entrado via link temporário após uma compra, você pode cadastrar uma senha abaixo (se já possuir senha, informe a atual).
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "12px" }}>
          <div className="field">
            <label htmlFor="acc-cur-pw">Senha atual (se já tiver)</label>
            <input
              id="acc-cur-pw"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="acc-new-pw">Nova senha (mín. 8 caracteres)</label>
            <input
              id="acc-new-pw"
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>
        </div>
        <div>
          <button type="submit" className="btn btn-outline">
            Salvar senha
          </button>
        </div>
      </form>

      <section
        aria-labelledby="privacy-title"
        style={{
          background: "#171214",
          border: "1px solid var(--border-dark)",
          padding: "22px",
          display: "grid",
          gap: "14px",
        }}
      >
        <h2 id="privacy-title" style={{ fontSize: "28px", color: "var(--gold)", marginBottom: 0 }}>
          Seus dados e privacidade (LGPD)
        </h2>
        <p style={{ fontSize: "13px", color: "var(--muted)", marginBottom: 0 }}>
          Você tem direito de acessar, corrigir e excluir seus dados pessoais. Veja como cuidamos deles na{" "}
          <Link href="/privacidade" style={{ color: "var(--gold)", textDecoration: "underline" }}>
            Política de Privacidade
          </Link>
          . Para corrigir nome ou telefone, abra um chamado no{" "}
          <Link href="/suporte" style={{ color: "var(--gold)", textDecoration: "underline" }}>
            suporte
          </Link>
          .
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
          <a className="btn btn-outline" href="/api/buyer/privacy/export" download>
            Baixar meus dados (JSON)
          </a>
          {privacyInfo?.canSelfDelete && !showDelete && (
            <button type="button" className="btn btn-outline" onClick={() => setShowDelete(true)}>
              Excluir minha conta
            </button>
          )}
        </div>

        {privacyInfo?.canSelfDelete && showDelete && (
          <form onSubmit={submitAccountDeletion} style={{ display: "grid", gap: "12px", borderTop: "1px solid var(--border-dark)", paddingTop: "14px" }}>
            {privacyInfo.deletionBlockers.length > 0 ? (
              <div role="alert" className="alert alert-error">
                <strong>Ainda não dá para excluir a conta:</strong>
                <ul style={{ margin: "6px 0 0", paddingLeft: "18px" }}>
                  {privacyInfo.deletionBlockers.map((b) => (
                    <li key={b}>{b}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <>
                <p style={{ fontSize: "13px", color: "var(--muted)", marginBottom: 0 }}>
                  <strong style={{ color: "var(--cream)" }}>Isso não pode ser desfeito.</strong> Apagaremos seu nome, e-mail,
                  telefone, senha e endereços. Registros de compras ficam guardados só pelo prazo exigido por lei. Baixe seus
                  dados antes, se quiser guardar uma cópia.
                </p>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "12px" }}>
                  <div className="field">
                    <label htmlFor="del-confirm">Digite EXCLUIR para confirmar</label>
                    <input
                      id="del-confirm"
                      required
                      autoComplete="off"
                      value={deleteConfirm}
                      onChange={(e) => setDeleteConfirm(e.target.value)}
                    />
                  </div>
                  {privacyInfo.hasPassword && (
                    <div className="field">
                      <label htmlFor="del-pass">Sua senha atual</label>
                      <input
                        id="del-pass"
                        type="password"
                        required
                        value={deletePassword}
                        onChange={(e) => setDeletePassword(e.target.value)}
                      />
                    </div>
                  )}
                </div>
              </>
            )}
            <div style={{ display: "flex", flexWrap: "wrap", gap: "10px" }}>
              {privacyInfo.deletionBlockers.length === 0 && (
                <button
                  type="submit"
                  className="btn btn-danger"
                  disabled={deleting || deleteConfirm.trim() !== "EXCLUIR"}
                >
                  {deleting ? "Excluindo..." : "Excluir conta definitivamente"}
                </button>
              )}
              <button type="button" className="btn btn-outline" onClick={() => setShowDelete(false)}>
                Cancelar
              </button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
