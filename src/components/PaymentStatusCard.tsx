"use client";

import { useCallback, useEffect, useState } from "react";
import { formatDateTimeBR } from "@/lib/format";

interface PaymentStatus {
  webhookUrl: string;
  accountId: string | null;
  accountName: string | null;
  lastValidWebhookAt: string | null;
  checks: Array<{ label: string; ok: boolean; hint: string }>;
}

/** Mostra ao admin o que já está pronto e o que falta para o Pix real funcionar. */
export function PaymentStatusCard() {
  const [status, setStatus] = useState<PaymentStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/payments/status", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setStatus(json as PaymentStatus);
      setError(null);
    } catch (err) {
      setError((err instanceof Error && err.message) || "Não foi possível verificar o Pix.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <section
      aria-labelledby="pix-status-title"
      style={{ background: "#171214", border: "1px solid var(--border-gold)", padding: "22px", display: "grid", gap: "14px", marginBottom: "18px" }}
    >
      <h2 id="pix-status-title" style={{ fontSize: "28px", color: "var(--gold)", marginBottom: 0 }}>
        Pix pelo Mercado Pago
      </h2>
      {error && <div role="alert" className="alert alert-error">{error}</div>}
      {status && (
        <>
          <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: "8px", fontSize: "14px" }}>
            {status.checks.map((check) => (
              <li key={check.label}>
                <strong style={{ color: check.ok ? "var(--gold)" : "var(--cream)" }}>
                  {check.ok ? "✓ Pronto" : "○ Falta"}
                </strong>{" "}
                {check.label}
                {!check.ok && <span style={{ color: "var(--muted)", display: "block" }}>{check.hint}</span>}
              </li>
            ))}
          </ul>
          <p style={{ fontSize: "13px", color: "var(--muted)", marginBottom: 0, overflowWrap: "anywhere" }}>
            URL do webhook: <code>{status.webhookUrl}</code>
            {status.accountId && (
              <>
                <br />
                Conta: {status.accountName ?? "sem apelido"} (ID {status.accountId})
              </>
            )}
            {status.lastValidWebhookAt && (
              <>
                <br />
                Último aviso recebido: {formatDateTimeBR(status.lastValidWebhookAt)}
              </>
            )}
          </p>
        </>
      )}
      <div>
        <button type="button" className="btn btn-outline" onClick={load} disabled={loading}>
          {loading ? "Verificando..." : "Verificar de novo"}
        </button>
      </div>
    </section>
  );
}
