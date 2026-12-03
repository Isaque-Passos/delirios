"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Html5Qrcode } from "html5-qrcode";
import { formatDateTimeBR } from "@/lib/format";

interface PortariaEvent {
  id: string;
  slug: string;
  title: string;
  startsAt: string | null;
  venueName: string | null;
  checkedInCount: number;
  validCount: number;
  recentLogs: Array<{
    id: string;
    outcome: string;
    scannedValue: string;
    createdAt: string;
    operator: { name: string };
    ticket: { code: string; holderName: string } | null;
  }>;
}

interface LookupResult {
  found: boolean;
  state: string;
  message: string;
  ticket?: {
    id: string;
    code: string;
    holderName: string;
    lotName: string;
    eventTitle: string;
    status: string;
    usedAt?: string | null;
    checkedInByName?: string | null;
  };
}

interface CheckinResult {
  ok: boolean;
  outcome: string;
  message: string;
  ticketCode?: string;
  holderName?: string;
  lotName?: string;
  usedAt?: string | null;
  checkedInByName?: string | null;
}

export function PortariaClient({ operatorName }: { operatorName: string }) {
  const [events, setEvents] = useState<PortariaEvent[]>([]);
  const [selectedEventId, setSelectedEventId] = useState("");
  const [codeInput, setCodeInput] = useState("");
  const [lookupResult, setLookupResult] = useState<LookupResult | null>(null);
  const [checkinResult, setCheckinResult] = useState<CheckinResult | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const scannerRef = useRef<Html5Qrcode | null>(null);

  const loadEvents = useCallback(async () => {
    try {
      const res = await fetch("/api/portaria/events", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Erro ao carregar eventos da portaria.");
        return;
      }
      const list = (data.events ?? []) as PortariaEvent[];
      setEvents(list);
      if (list.length > 0 && !selectedEventId) {
        setSelectedEventId(list[0].id);
      }
    } catch {
      setError("Falha de conexão com o servidor.");
    }
  }, [selectedEventId]);

  useEffect(() => {
    loadEvents();
  }, [loadEvents]);

  async function stopCamera() {
    if (scannerRef.current) {
      try {
        await scannerRef.current.stop();
        scannerRef.current.clear();
      } catch {
        // Ignore cleanup errors
      }
      scannerRef.current = null;
    }
    setCameraActive(false);
  }

  useEffect(() => {
    return () => {
      if (scannerRef.current) {
        scannerRef.current.stop().catch(() => undefined);
      }
    };
  }, []);

  async function handleLookup(value: string) {
    if (!selectedEventId || !value.trim()) return;
    setBusy(true);
    setError(null);
    setCheckinResult(null);
    try {
      const res = await fetch("/api/portaria/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: selectedEventId, scannedValue: value.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Erro ao consultar ingresso.");
      } else {
        setLookupResult(data);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmCheckin(value: string) {
    if (!selectedEventId || !value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/portaria/checkin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: selectedEventId, scannedValue: value.trim() }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Erro ao validar entrada.");
      } else {
        setCheckinResult(data);
        setLookupResult(null);
        await loadEvents();
      }
    } finally {
      setBusy(false);
    }
  }

  async function startCamera() {
    setCameraError(null);
    try {
      const scanner = new Html5Qrcode("delirio-qr-reader");
      scannerRef.current = scanner;
      setCameraActive(true);
      await scanner.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 220, height: 220 } },
        async (decodedText) => {
          setCodeInput(decodedText);
          await stopCamera();
          await handleLookup(decodedText);
        },
        () => undefined
      );
    } catch {
      setCameraActive(false);
      setCameraError(
        "Não foi possível abrir a câmera neste dispositivo. Use o campo de busca/digitação manual abaixo."
      );
    }
  }

  const currentEvent = events.find((e) => e.id === selectedEventId) ?? null;

  return (
    <div style={{ display: "grid", gap: "22px" }}>
      <div style={{ background: "#171214", border: "1px solid var(--border-gold)", padding: "22px" }}>
        <span className="badge badge-gold">PORTARIA ONLINE · OPERADOR: {operatorName}</span>
        <h1 style={{ fontSize: "44px", margin: "10px 0 8px" }}>Validação de ingressos</h1>
        <p style={{ color: "var(--muted)", fontSize: "13px", marginBottom: 0 }}>
          Toda leitura é validada em tempo real no servidor PostgreSQL para impedir entradas duplicadas. Este modo exige conexão ativa com a internet.
        </p>
      </div>

      {error && (
        <div role="alert" className="alert alert-error">
          {error}
        </div>
      )}

      {events.length === 0 ? (
        <div className="alert">
          Nenhum evento autorizado ou publicado disponível para este operador no momento.
        </div>
      ) : (
        <>
          <div style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "22px", display: "grid", gap: "16px" }}>
            <div className="field">
              <label htmlFor="portaria-event">Evento em validação</label>
              <select
                id="portaria-event"
                value={selectedEventId}
                onChange={(e) => {
                  setSelectedEventId(e.target.value);
                  setLookupResult(null);
                  setCheckinResult(null);
                }}
              >
                {events.map((ev) => (
                  <option key={ev.id} value={ev.id}>
                    {ev.title} ({ev.checkedInCount} entradas / {ev.validCount} pendentes)
                  </option>
                ))}
              </select>
            </div>

            {currentEvent && (
              <div style={{ display: "flex", gap: "16px", flexWrap: "wrap", fontSize: "13px", color: "var(--gold)" }}>
                <span className="tabular">Entradas confirmadas: <strong>{currentEvent.checkedInCount}</strong></span>
                <span className="tabular">Ingressos válidos restantes: <strong>{currentEvent.validCount}</strong></span>
              </div>
            )}

            <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
              {!cameraActive ? (
                <button type="button" className="btn btn-gold" onClick={startCamera}>
                  Ler QR Code pela câmera
                </button>
              ) : (
                <button type="button" className="btn btn-danger" onClick={stopCamera}>
                  Parar câmera
                </button>
              )}
            </div>

            {cameraError && (
              <div role="status" className="alert">
                {cameraError}
              </div>
            )}

            <div id="delirio-qr-reader" style={{ width: "100%", maxWidth: "360px" }} />

            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleLookup(codeInput);
              }}
              style={{ display: "grid", gap: "12px" }}
            >
              <div className="field">
                <label htmlFor="portaria-code">Ou digite o código / token do ingresso</label>
                <input
                  id="portaria-code"
                  placeholder="Ex.: DL-ABCD-1234 ou DELIRIO_TICKET:..."
                  value={codeInput}
                  onChange={(e) => setCodeInput(e.target.value)}
                />
              </div>

              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                <button type="submit" className="btn btn-outline" disabled={busy || !codeInput.trim()}>
                  Consultar ingresso (não consome)
                </button>
                <button
                  type="button"
                  className="btn btn-gold"
                  disabled={busy || !codeInput.trim()}
                  onClick={() => handleConfirmCheckin(codeInput)}
                >
                  Confirmar entrada agora
                </button>
              </div>
            </form>
          </div>

          {lookupResult && (
            <div
              role="status"
              className={`alert ${
                lookupResult.state === "VALID" ? "alert-ok" : "alert-error"
              }`}
              style={{ display: "grid", gap: "10px" }}
            >
              <strong style={{ fontSize: "18px" }}>
                Consulta: {lookupResult.state} — {lookupResult.message}
              </strong>
              {lookupResult.ticket && (
                <div style={{ fontSize: "14px" }}>
                  <div>Código: <strong>{lookupResult.ticket.code}</strong> · Lote: {lookupResult.ticket.lotName}</div>
                  <div>Portador: {lookupResult.ticket.holderName} · Evento: {lookupResult.ticket.eventTitle}</div>
                  {lookupResult.ticket.usedAt && (
                    <div>Utilizado em: {formatDateTimeBR(lookupResult.ticket.usedAt)}</div>
                  )}
                </div>
              )}
              {lookupResult.state === "VALID" && (
                <div>
                  <button
                    type="button"
                    className="btn btn-gold"
                    disabled={busy}
                    onClick={() => handleConfirmCheckin(codeInput)}
                  >
                    Confirmar entrada na portaria ✓
                  </button>
                </div>
              )}
            </div>
          )}

          {checkinResult && (
            <div
              role="alert"
              className={`alert ${checkinResult.ok ? "alert-ok" : "alert-error"}`}
            >
              <strong style={{ fontSize: "20px", display: "block", marginBottom: "4px" }}>
                {checkinResult.ok ? "ENTRADA CONFIRMADA ✓" : `RECUSADO (${checkinResult.outcome})`}
              </strong>
              <div>{checkinResult.message}</div>
              {checkinResult.ticketCode && (
                <div style={{ fontSize: "13px", marginTop: "6px" }}>
                  Ingresso: <strong>{checkinResult.ticketCode}</strong>
                  {checkinResult.holderName ? ` · Portador: ${checkinResult.holderName}` : ""}
                  {checkinResult.usedAt ? ` · Horário: ${formatDateTimeBR(checkinResult.usedAt)}` : ""}
                </div>
              )}
            </div>
          )}

          {currentEvent && (
            <div style={{ background: "#171214", border: "1px solid var(--border-dark)", padding: "22px" }}>
              <h2 style={{ fontSize: "28px", color: "var(--gold)", marginBottom: "12px" }}>
                Últimas leituras registradas
              </h2>
              {currentEvent.recentLogs.length === 0 ? (
                <p style={{ color: "var(--muted)", marginBottom: 0 }}>Nenhuma leitura registrada ainda.</p>
              ) : (
                <div style={{ display: "grid", gap: "8px", fontSize: "13px" }}>
                  {currentEvent.recentLogs.map((log) => (
                    <div
                      key={log.id}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        gap: "8px",
                        borderBottom: "1px solid var(--border-dark)",
                        paddingBottom: "8px",
                      }}
                    >
                      <span>
                        <strong>{log.outcome}</strong> ·{" "}
                        {log.ticket ? `${log.ticket.code} (${log.ticket.holderName})` : log.scannedValue}
                      </span>
                      <span style={{ color: "var(--muted)" }}>
                        {formatDateTimeBR(log.createdAt)} · Op.: {log.operator.name}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
