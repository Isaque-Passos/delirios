import { formatCentsBRL } from "@/lib/format";
import { getSiteSettings } from "@/lib/settings/settings";

export const dynamic = "force-dynamic";

export default async function PoliticasPage() {
  const settings = await getSiteSettings();

  return (
    <section className="surface-cream" style={{ padding: "64px 0" }}>
      <div className="container" style={{ maxWidth: "900px" }}>
        <p className="eyebrow eyebrow-wine">TRANSPARÊNCIA E REGRAS</p>
        <h1 style={{ fontSize: "clamp(40px, 5vw, 64px)", color: "var(--wine)", marginBottom: "24px" }}>
          Entrega, cancelamento e privacidade
        </h1>

        <div style={{ display: "grid", gap: "22px" }}>
          <article style={{ background: "#e9e2d6", padding: "24px", border: "1px solid var(--border-light)" }}>
            <h2 style={{ fontSize: "30px", color: "var(--wine)", marginBottom: "10px" }}>
              Entregas em {settings.deliveryCity}/{settings.deliveryState}
            </h2>
            <p style={{ marginBottom: "8px" }}>
              As entregas de produtos da loja são realizadas em domicílio exclusivamente dentro de{" "}
              <strong>{settings.deliveryCity}/{settings.deliveryState}</strong>. Ingressos são digitais e não têm cobrança de frete.
            </p>
            <p style={{ marginBottom: "8px" }}>
              Taxa vigente:{" "}
              <strong>
                {settings.deliveryConfigReady && settings.deliveryFeeCents !== null
                  ? formatCentsBRL(settings.deliveryFeeCents)
                  : "Ainda não definida (checkout de produtos permanece bloqueado em produção até definição)"}
              </strong>
              <br />
              Prazo estimado:{" "}
              <strong>{settings.deliveryDeadlineText || "A definir pela organização"}</strong>
            </p>
            {settings.deliveryPolicyText && (
              <p style={{ color: "var(--ink-muted)", marginBottom: 0, whiteSpace: "pre-line" }}>
                {settings.deliveryPolicyText}
              </p>
            )}
          </article>

          <article style={{ background: "#e9e2d6", padding: "24px", border: "1px solid var(--border-light)" }}>
            <h2 style={{ fontSize: "30px", color: "var(--wine)", marginBottom: "10px" }}>
              Cancelamentos e reembolsos
            </h2>
            {settings.cancellationPolicyText ? (
              <p style={{ whiteSpace: "pre-line", marginBottom: 0 }}>{settings.cancellationPolicyText}</p>
            ) : (
              <p style={{ color: "var(--ink-muted)", marginBottom: 0 }}>
                As regras comerciais definitivas de cancelamento e reembolso estão em validação pela organização da Atlética Delírio. Enquanto isso, toda solicitação registrada pela área do comprador passa por análise administrativa antes da execução de reembolso.
              </p>
            )}
          </article>

          <article style={{ background: "#e9e2d6", padding: "24px", border: "1px solid var(--border-light)" }}>
            <h2 style={{ fontSize: "30px", color: "var(--wine)", marginBottom: "10px" }}>
              Privacidade e uso de dados
            </h2>
            {settings.privacyPolicyText ? (
              <p style={{ whiteSpace: "pre-line", marginBottom: 0 }}>{settings.privacyPolicyText}</p>
            ) : (
              <p style={{ color: "var(--ink-muted)", marginBottom: 0 }}>
                Coletamos apenas os dados necessários para identificar o comprador, emitir ingressos com QR Code sem dados pessoais expostos, processar pagamentos Pix e entregar pedidos em Araxá/MG. O texto jurídico completo será publicado após revisão da organização.
              </p>
            )}
          </article>
        </div>
      </div>
    </section>
  );
}
