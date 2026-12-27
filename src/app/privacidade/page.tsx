import type { Metadata } from "next";
import Link from "next/link";
import { getSiteSettings } from "@/lib/settings/settings";
import { COOKIE_INVENTORY, PRIVACY_POLICY_UPDATED_LABEL } from "@/lib/privacy/policy";
import { CookiePreferencesLink } from "@/components/CookieConsent";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Política de Privacidade — Atlética Delírio",
  description: "Como a Atlética Delírio coleta, usa e protege seus dados pessoais, conforme a LGPD (Lei 13.709/2018).",
};

const card: React.CSSProperties = {
  background: "#e9e2d6",
  padding: "24px",
  border: "1px solid var(--border-light)",
};
const h2: React.CSSProperties = { fontSize: "30px", color: "var(--wine)", marginBottom: "10px" };
const list: React.CSSProperties = { margin: "0 0 8px", paddingLeft: "20px", display: "grid", gap: "6px" };
const cell: React.CSSProperties = { padding: "8px 10px", borderBottom: "1px solid var(--border-light)", textAlign: "left", verticalAlign: "top" };

export default async function PrivacidadePage() {
  const settings = await getSiteSettings();
  const contact = settings.officialEmail;

  return (
    <section className="surface-cream" style={{ padding: "64px 0" }}>
      <div className="container" style={{ maxWidth: "900px" }}>
        <p className="eyebrow eyebrow-wine">LGPD · LEI 13.709/2018</p>
        <h1 style={{ fontSize: "clamp(40px, 5vw, 64px)", color: "var(--wine)", marginBottom: "8px" }}>
          Política de Privacidade
        </h1>
        <p style={{ color: "var(--ink-muted)", marginBottom: "24px" }}>Última atualização: {PRIVACY_POLICY_UPDATED_LABEL}</p>

        <div style={{ display: "grid", gap: "22px" }}>
          <article style={card}>
            <h2 style={h2}>1. Quem cuida dos seus dados</h2>
            <p>
              A <strong>{settings.athleticName}</strong>, atlética do curso de {settings.courseName} do{" "}
              {settings.institutionName} ({settings.cityState}), é a <strong>controladora</strong> dos dados pessoais
              tratados neste site. Isso quer dizer que somos nós que decidimos como e por que seus dados são usados.
            </p>
            <p style={{ marginBottom: 0 }}>
              Canal de privacidade (encarregado):{" "}
              {contact ? (
                <a href={`mailto:${contact}`} style={{ textDecoration: "underline" }}>{contact}</a>
              ) : (
                <Link href="/suporte" style={{ textDecoration: "underline" }}>página de Contato e suporte</Link>
              )}
              . Use esse canal para qualquer dúvida ou pedido sobre seus dados.
            </p>
          </article>

          <article style={card}>
            <h2 style={h2}>2. Quais dados coletamos</h2>
            <ul style={list}>
              <li><strong>Cadastro e compra:</strong> nome, e-mail, telefone/WhatsApp (opcional) e senha (guardada só em formato criptografado, nunca em texto).</li>
              <li><strong>Entrega de produtos:</strong> nome de quem recebe, telefone e endereço em {settings.deliveryCity}/{settings.deliveryState}.</li>
              <li><strong>Pedidos e ingressos:</strong> itens comprados, valores, status do pagamento, ingressos emitidos e registro de entrada na portaria.</li>
              <li><strong>Atendimento:</strong> mensagens que você envia pelo suporte e pedidos de cancelamento.</li>
              <li><strong>Segurança:</strong> registros de acesso (data, hora, navegador e um identificador de IP embaralhado) para evitar fraudes e invasões.</li>
            </ul>
            <p style={{ marginBottom: 0 }}>
              <strong>Não coletamos</strong> dados de cartão nem dados bancários: o pagamento via Pix é processado pelo Mercado Pago.
              Também não coletamos dados sensíveis (saúde, religião, biometria etc.). Não vendemos seus dados.
            </p>
          </article>

          <article style={card}>
            <h2 style={h2}>3. Para que usamos e com qual base legal</h2>
            <ul style={list}>
              <li><strong>Vender e entregar ingressos e produtos</strong>, emitir o QR Code e conferir na portaria: execução de contrato (art. 7º, V).</li>
              <li><strong>Enviar e-mails sobre seu pedido</strong> (confirmação, link de acesso, entrega): execução de contrato (art. 7º, V).</li>
              <li><strong>Guardar registros de vendas, pagamentos e reembolsos</strong>: cumprimento de obrigação legal (art. 7º, II), como as regras fiscais e do Código de Defesa do Consumidor.</li>
              <li><strong>Prevenir fraudes e proteger contas</strong> (limites de tentativas, registros de auditoria): legítimo interesse e proteção do titular (art. 7º, IX, e art. 11, II, &quot;g&quot;).</li>
              <li><strong>Responder seus pedidos de suporte</strong>: execução de contrato e exercício regular de direitos (art. 7º, V e VI).</li>
              <li><strong>Cookies opcionais de análise ou marketing</strong>, se um dia usarmos: somente com seu consentimento (art. 7º, I).</li>
            </ul>
          </article>

          <article style={card}>
            <h2 style={h2}>4. Com quem compartilhamos</h2>
            <p>Só compartilhamos o necessário com os serviços que fazem o site funcionar:</p>
            <ul style={list}>
              <li><strong>Mercado Pago</strong>: processamento do pagamento Pix.</li>
              <li><strong>Vercel</strong>: hospedagem do site.</li>
              <li><strong>Supabase</strong>: banco de dados e armazenamento de imagens.</li>
              <li><strong>Provedor de e-mail</strong>: envio das mensagens sobre seus pedidos.</li>
              <li><strong>Autoridades</strong>: quando houver obrigação legal ou ordem judicial.</li>
            </ul>
            <p style={{ marginBottom: 0 }}>
              Alguns desses serviços podem guardar dados em servidores fora do Brasil. Nesses casos, a transferência
              segue o art. 33 da LGPD, com fornecedores que adotam cláusulas contratuais e padrões de segurança reconhecidos.
            </p>
          </article>

          <article style={card}>
            <h2 style={h2}>5. Por quanto tempo guardamos</h2>
            <ul style={list}>
              <li><strong>Conta:</strong> enquanto ela estiver ativa ou até você pedir a exclusão.</li>
              <li><strong>Pedidos, pagamentos e reembolsos:</strong> por até 5 anos após a compra, para cumprir obrigações fiscais e de defesa do consumidor.</li>
              <li><strong>Endereço de entrega:</strong> até a entrega ser concluída e o prazo de reclamação acabar; ao excluir a conta, é apagado.</li>
              <li><strong>Registros de acesso e auditoria:</strong> pelo prazo necessário à segurança, no mínimo 6 meses (Marco Civil da Internet, art. 15).</li>
              <li><strong>Links de acesso por e-mail:</strong> expiram em 15 minutos e só funcionam uma vez.</li>
            </ul>
          </article>

          <article style={card}>
            <h2 style={h2}>6. Seus direitos</h2>
            <p>Pela LGPD (art. 18), você pode a qualquer momento:</p>
            <ul style={list}>
              <li>confirmar se tratamos seus dados e <strong>acessá-los</strong>;</li>
              <li><strong>corrigir</strong> dados incompletos ou errados;</li>
              <li>pedir <strong>anonimização, bloqueio ou eliminação</strong> de dados desnecessários;</li>
              <li>receber seus dados em formato aberto (<strong>portabilidade</strong>);</li>
              <li>saber com quem compartilhamos seus dados;</li>
              <li><strong>revogar o consentimento</strong> de cookies opcionais;</li>
              <li>reclamar à <a href="https://www.gov.br/anpd" target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>ANPD</a> (Autoridade Nacional de Proteção de Dados).</li>
            </ul>
            <p style={{ marginBottom: 0 }}>
              <strong>Como exercer:</strong> na <Link href="/minha-conta" style={{ textDecoration: "underline" }}>Área do comprador</Link>,
              em &quot;Seus dados e privacidade&quot;, você baixa uma cópia dos seus dados e pode excluir sua conta na hora. Para
              outros pedidos, fale com a gente pelo canal do item 1. Respondemos em até 15 dias.
            </p>
          </article>

          <article style={card}>
            <h2 style={h2}>7. Exclusão da conta</h2>
            <p style={{ marginBottom: 0 }}>
              Ao excluir a conta, apagamos seu nome, e-mail, telefone, senha, endereços e sessões, e a conta deixa de existir.
              Os registros de pedidos e pagamentos ficam guardados apenas pelo prazo legal (item 5), sem uso para outra finalidade.
              Se houver pedido em andamento, entrega pendente ou ingresso válido para um evento que ainda vai acontecer, a exclusão
              só é liberada depois que isso for concluído, para você não perder o que comprou.
            </p>
          </article>

          <article style={card} id="cookies">
            <h2 style={h2}>8. Cookies</h2>
            <p>
              Cookies são pequenos arquivos guardados no seu navegador. Hoje usamos <strong>apenas cookies necessários</strong>,
              que não dependem de consentimento porque sem eles o site não funciona. Se um dia usarmos cookies de análise ou
              marketing, eles só serão ativados se você permitir.
            </p>
            <div style={{ overflowX: "auto", marginBottom: "12px" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "14px" }}>
                <thead>
                  <tr>
                    <th style={cell}>Nome</th>
                    <th style={cell}>Tipo</th>
                    <th style={cell}>Para que serve</th>
                    <th style={cell}>Duração</th>
                  </tr>
                </thead>
                <tbody>
                  {COOKIE_INVENTORY.map((c) => (
                    <tr key={c.name}>
                      <td style={{ ...cell, fontFamily: "monospace", fontSize: "12px" }}>{c.name}</td>
                      <td style={cell}>{c.category}</td>
                      <td style={cell}>{c.purpose}</td>
                      <td style={cell}>{c.duration}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p style={{ marginBottom: 0, color: "var(--wine)", fontWeight: 600 }}>
              <CookiePreferencesLink />
            </p>
          </article>

          <article style={card}>
            <h2 style={h2}>9. Segurança</h2>
            <p style={{ marginBottom: 0 }}>
              Usamos conexão criptografada (HTTPS), senhas com hash, acesso restrito ao painel administrativo, banco de dados
              protegido e registros de auditoria. Os QR Codes dos ingressos não mostram dados pessoais. Se acontecer um incidente
              de segurança que possa causar risco ou dano relevante, avisaremos você e a ANPD, como manda o art. 48 da LGPD.
            </p>
          </article>

          <article style={card}>
            <h2 style={h2}>10. Menores de idade</h2>
            <p style={{ marginBottom: 0 }}>
              O site é voltado a estudantes universitários. Menores de 18 anos só devem comprar com autorização de um responsável,
              e alguns eventos podem ter classificação etária própria, informada na página do evento.
            </p>
          </article>

          {settings.privacyPolicyText && (
            <article style={card}>
              <h2 style={h2}>Informações adicionais</h2>
              <p style={{ whiteSpace: "pre-line", marginBottom: 0 }}>{settings.privacyPolicyText}</p>
            </article>
          )}

          <article style={card}>
            <h2 style={h2}>11. Mudanças nesta política</h2>
            <p style={{ marginBottom: 0 }}>
              Podemos atualizar esta política. Quando a mudança for relevante, avisaremos no site. A data no topo mostra a
              versão em vigor.
            </p>
          </article>
        </div>
      </div>
    </section>
  );
}
