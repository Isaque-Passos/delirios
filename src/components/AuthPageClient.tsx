"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

export function AuthPageClient({ initialError }: { initialError?: string }) {
  const router = useRouter();
  const [tab, setTab] = useState<"login" | "register" | "magic">("login");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [acceptPrivacy, setAcceptPrivacy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(
    initialError === "link-expirado"
      ? "Este link de acesso expirou ou já foi utilizado. Solicite um novo link."
      : initialError === "link-invalido"
      ? "Link de acesso inválido."
      : null
  );
  const [magicResult, setMagicResult] = useState<{ message: string; previewUrl?: string } | null>(null);

  async function submitLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Não foi possível entrar.");
        return;
      }
      if (data.user?.role === "ADMIN") router.push("/admin");
      else if (data.user?.role === "DOORKEEPER") router.push("/portaria");
      else router.push("/minha-conta");
      router.refresh();
    } catch {
      setError("Falha de conexão ao autenticar.");
    } finally {
      setLoading(false);
    }
  }

  async function submitRegister(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, phone: phone || null, password, acceptPrivacy }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Não foi possível concluir o cadastro.");
        return;
      }
      router.push("/minha-conta");
      router.refresh();
    } catch {
      setError("Falha de conexão ao cadastrar.");
    } finally {
      setLoading(false);
    }
  }

  async function submitMagic(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setMagicResult(null);
    try {
      const res = await fetch("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Não foi possível enviar o link.");
        return;
      }
      setMagicResult({
        message: data.message,
        previewUrl: data.homologPreviewUrl,
      });
    } catch {
      setError("Falha de conexão ao solicitar link.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ background: "#171214", border: "1px solid var(--border-gold)", padding: "28px" }}>
      <div role="tablist" aria-label="Modo de acesso" style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "22px" }}>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "login"}
          className={`btn ${tab === "login" ? "btn-gold" : "btn-outline"}`}
          onClick={() => {
            setTab("login");
            setError(null);
          }}
        >
          Entrar com senha
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "magic"}
          className={`btn ${tab === "magic" ? "btn-gold" : "btn-outline"}`}
          onClick={() => {
            setTab("magic");
            setError(null);
          }}
        >
          Link por e-mail
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "register"}
          className={`btn ${tab === "register" ? "btn-gold" : "btn-outline"}`}
          onClick={() => {
            setTab("register");
            setError(null);
          }}
        >
          Criar conta
        </button>
      </div>

      {error && (
        <div role="alert" className="alert alert-error" style={{ marginBottom: "18px" }}>
          {error}
        </div>
      )}

      {tab === "login" && (
        <form onSubmit={submitLogin} style={{ display: "grid", gap: "16px" }}>
          <div className="field">
            <label htmlFor="login-email">E-mail</label>
            <input id="login-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="login-pass">Senha</label>
            <input id="login-pass" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <button type="submit" className="btn btn-gold" disabled={loading}>
            {loading ? "Entrando..." : "Entrar ↗"}
          </button>
        </form>
      )}

      {tab === "magic" && (
        <form onSubmit={submitMagic} style={{ display: "grid", gap: "16px" }}>
          <p style={{ color: "var(--muted)", fontSize: "13px", marginBottom: 0 }}>
            Receba um link de acesso temporário (expira em 15 minutos e funciona uma única vez). Ideal para acessar seus ingressos e pedidos sem lembrar senha.
            Se ainda não tiver conta, ela será criada com este e-mail, conforme a{" "}
            <Link href="/privacidade" target="_blank" style={{ color: "var(--gold)", textDecoration: "underline" }}>
              Política de Privacidade
            </Link>
            .
          </p>
          <div className="field">
            <label htmlFor="magic-email">Seu e-mail</label>
            <input id="magic-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <button type="submit" className="btn btn-gold" disabled={loading}>
            {loading ? "Gerando link..." : "Enviar link de acesso ↗"}
          </button>
          {magicResult && (
            <div role="status" className="alert alert-ok">
              <div>{magicResult.message}</div>
              {magicResult.previewUrl && (
                <div style={{ marginTop: "8px" }}>
                  <strong>Link de homologação (outbox local):</strong>{" "}
                  <a href={magicResult.previewUrl} style={{ textDecoration: "underline", wordBreak: "break-all" }}>
                    {magicResult.previewUrl}
                  </a>
                </div>
              )}
            </div>
          )}
        </form>
      )}

      {tab === "register" && (
        <form onSubmit={submitRegister} style={{ display: "grid", gap: "16px" }}>
          <div className="field">
            <label htmlFor="reg-name">Nome completo</label>
            <input id="reg-name" required minLength={2} value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="reg-email">E-mail</label>
            <input id="reg-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="reg-phone">WhatsApp / Telefone (opcional)</label>
            <input id="reg-phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="reg-pass">Senha (mínimo 8 caracteres)</label>
            <input id="reg-pass" type="password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <label style={{ display: "flex", gap: "10px", alignItems: "flex-start", fontSize: "13px", color: "var(--muted)" }}>
            <input
              type="checkbox"
              required
              checked={acceptPrivacy}
              onChange={(e) => setAcceptPrivacy(e.target.checked)}
              style={{ marginTop: "3px", width: "18px", height: "18px", accentColor: "var(--gold)" }}
            />
            <span>
              Li e estou de acordo com a{" "}
              <Link href="/privacidade" target="_blank" style={{ color: "var(--gold)", textDecoration: "underline" }}>
                Política de Privacidade
              </Link>{" "}
              e com o uso dos meus dados para cadastro e compras.
            </span>
          </label>
          <button type="submit" className="btn btn-gold" disabled={loading || !acceptPrivacy}>
            {loading ? "Criando conta..." : "Criar conta e entrar ↗"}
          </button>
        </form>
      )}
    </div>
  );
}
