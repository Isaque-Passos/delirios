"use client";

import { useState } from "react";

interface SupportFormProps {
  defaultName?: string;
  defaultEmail?: string;
  orders?: Array<{ id: string; code: string }>;
}

export function SupportFormClient({ defaultName = "", defaultEmail = "", orders = [] }: SupportFormProps) {
  const [name, setName] = useState(defaultName);
  const [email, setEmail] = useState(defaultEmail);
  const [orderId, setOrderId] = useState("");
  const [category, setCategory] = useState("GENERAL");
  const [subject, setSubject] = useState("");
  const [messageBody, setMessageBody] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [protocol, setProtocol] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setProtocol(null);

    try {
      const res = await fetch("/api/support", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requesterName: name,
          requesterEmail: email,
          orderId: orderId || null,
          category,
          subject,
          messageBody,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Não foi possível abrir o chamado.");
        return;
      }
      setProtocol(data.ticket.protocol);
      setSubject("");
      setMessageBody("");
    } catch {
      setError("Falha de conexão ao enviar chamado.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <form onSubmit={onSubmit} style={{ display: "grid", gap: "16px" }}>
      {error && (
        <div role="alert" className="alert alert-error">
          {error}
        </div>
      )}
      {protocol && (
        <div role="status" className="alert alert-ok">
          Chamado registrado com sucesso! Protocolo: <strong>{protocol}</strong>. Se você estiver logado, acompanhe as respostas na Área do Comprador.
        </div>
      )}

      <div className="field">
        <label htmlFor="sup-name">Nome completo</label>
        <input
          id="sup-name"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={Boolean(defaultName)}
        />
      </div>

      <div className="field">
        <label htmlFor="sup-email">E-mail de contato</label>
        <input
          id="sup-email"
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={Boolean(defaultEmail)}
        />
      </div>

      {orders.length > 0 && (
        <div className="field">
          <label htmlFor="sup-order">Vincular a um pedido (opcional)</label>
          <select id="sup-order" value={orderId} onChange={(e) => setOrderId(e.target.value)}>
            <option value="">Sem vínculo específico</option>
            {orders.map((o) => (
              <option key={o.id} value={o.id}>
                Pedido {o.code}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="field">
        <label htmlFor="sup-cat">Assunto / Categoria</label>
        <select id="sup-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="GENERAL">Dúvida geral</option>
          <option value="TICKET">Ingresso / Portaria</option>
          <option value="ORDER">Pagamento / Pedido</option>
          <option value="DELIVERY">Entrega em Araxá</option>
          <option value="CANCELLATION">Cancelamento / Reembolso</option>
        </select>
      </div>

      <div className="field">
        <label htmlFor="sup-subject">Título do chamado</label>
        <input
          id="sup-subject"
          required
          minLength={3}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder="Ex.: Dúvida sobre ingresso ou entrega"
        />
      </div>

      <div className="field">
        <label htmlFor="sup-msg">Mensagem</label>
        <textarea
          id="sup-msg"
          rows={4}
          required
          minLength={5}
          value={messageBody}
          onChange={(e) => setMessageBody(e.target.value)}
          placeholder="Descreva os detalhes para agilizar o atendimento."
        />
      </div>

      <button type="submit" className="btn btn-wine" disabled={loading}>
        {loading ? "Enviando chamado..." : "Enviar chamado"}
      </button>
    </form>
  );
}
