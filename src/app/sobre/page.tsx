import Link from "next/link";
import { getSiteSettings } from "@/lib/settings/settings";

export const dynamic = "force-dynamic";

export default async function SobrePage() {
  const settings = await getSiteSettings();
  const board = Array.isArray(settings.boardMembersJson)
    ? (settings.boardMembersJson as Array<{ name: string; role: string }>)
    : [];

  return (
    <section className="surface-cream" style={{ padding: "64px 0" }}>
      <div className="container" style={{ maxWidth: "920px" }}>
        <p className="eyebrow eyebrow-wine">INSTITUCIONAL</p>
        <h1 style={{ fontSize: "clamp(44px, 5vw, 68px)", color: "var(--wine)", marginBottom: "20px" }}>
          {settings.athleticName}
        </h1>
        <p style={{ fontSize: "19px", lineHeight: 1.55, marginBottom: "24px" }}>
          {settings.aboutSummary}
        </p>

        <div style={{ display: "grid", gap: "24px", marginTop: "32px" }}>
          <div style={{ background: "#e9e2d6", padding: "24px", border: "1px solid var(--border-light)" }}>
            <h2 style={{ fontSize: "30px", color: "var(--wine)", marginBottom: "10px" }}>
              Foco e participação
            </h2>
            <p style={{ marginBottom: "10px" }}>
              Curso de referência: <strong>{settings.courseName} — {settings.institutionName}</strong> ({settings.cityState}).
            </p>
            <p style={{ marginBottom: "10px" }}>
              As festas e encontros são abertos ao público, com foco exclusivo em integração universitária (não há equipes ou modalidades esportivas).
            </p>
            <p style={{ marginBottom: 0 }}>{settings.commissionJoinText}</p>
          </div>

          <div style={{ background: "#e9e2d6", padding: "24px", border: "1px solid var(--border-light)" }}>
            <h2 style={{ fontSize: "30px", color: "var(--wine)", marginBottom: "10px" }}>
              História da atlética
            </h2>
            {settings.aboutHistory.trim() ? (
              <p style={{ whiteSpace: "pre-line", marginBottom: 0 }}>{settings.aboutHistory}</p>
            ) : (
              <p style={{ color: "var(--ink-muted)", marginBottom: 0 }}>
                Rascunho institucional: o texto completo da história da Atlética Delírio será publicado após definição pela diretoria.
              </p>
            )}
          </div>

          <div style={{ background: "#e9e2d6", padding: "24px", border: "1px solid var(--border-light)" }}>
            <h2 style={{ fontSize: "30px", color: "var(--wine)", marginBottom: "10px" }}>
              Diretoria
            </h2>
            {board.length > 0 ? (
              <ul style={{ margin: 0, paddingLeft: "20px" }}>
                {board.map((m, idx) => (
                  <li key={idx}>
                    <strong>{m.name}</strong> — {m.role}
                  </li>
                ))}
              </ul>
            ) : (
              <p style={{ color: "var(--ink-muted)", marginBottom: 0 }}>
                Lista oficial da diretoria ainda não informada e será atualizada pelo painel administrativo assim que aprovada.
              </p>
            )}
          </div>

          <div style={{ background: "#e9e2d6", padding: "24px", border: "1px solid var(--border-light)" }}>
            <h2 style={{ fontSize: "30px", color: "var(--wine)", marginBottom: "10px" }}>
              Canais oficiais
            </h2>
            <p style={{ marginBottom: "8px" }}>
              Instagram oficial: <strong>{settings.instagramHandle}</strong>
            </p>
            <p style={{ marginBottom: "16px", color: "var(--ink-muted)" }}>
              {settings.officialEmail
                ? `E-mail oficial: ${settings.officialEmail}`
                : "E-mail/canal adicional de atendimento ainda em definição pela organização."}
            </p>
            <Link href="/suporte" className="btn btn-wine">
              Abrir chamado de atendimento ↗
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
