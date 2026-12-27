# LGPD — o que o site faz e o que fica com a diretoria

## O que já está no site
- **Política de Privacidade** em `/privacidade` (controlador, dados coletados, bases legais, compartilhamento, retenção, direitos, cookies, segurança). Link no rodapé, no cadastro, no link por e-mail e nos dois checkouts.
- **Banner de cookies** na primeira visita: "Aceitar todos", "Só os necessários" ou "Personalizar". A escolha vale 6 meses e pode ser mudada em "Preferências de cookies" no rodapé.
  - Hoje o site só usa cookies **necessários** (`delirio_session`, `delirio_order_cap`, `delirio_cookie_consent`) e o carrinho no armazenamento local.
  - Se um dia entrar Google Analytics, Meta Pixel etc., carregue o script **só** se `hasCookieConsent("analytics")` ou `hasCookieConsent("marketing")` (em `src/lib/privacy/cookie-consent-client.ts`) retornar `true`, e adicione o cookie novo em `COOKIE_INVENTORY` (`src/lib/privacy/policy.ts`).
- **Cadastro** exige marcar ciência da política; o banco guarda data e versão (`privacyAcceptedAt`, `privacyPolicyVersion`).
- **Área do comprador → "Seus dados e privacidade"**: baixar os dados em JSON e excluir a conta.
  - A exclusão anonimiza nome, e-mail, telefone, senha, endereços, sessões e e-mails enviados. Pedidos e pagamentos ficam (obrigação legal), sem telefone.
  - Fica bloqueada enquanto houver pedido em aberto, entrega pendente, cancelamento/reembolso em andamento ou ingresso válido para evento futuro.
  - Admin e portaria não se excluem por aí.

## O que a diretoria precisa fazer
1. **Preencher o e-mail oficial** no painel (Configurações). Ele aparece na política como canal do encarregado. Sem ele, a política aponta para a página de suporte.
2. **Responder pedidos de titulares em até 15 dias** (correção de dados, dúvidas). Correção de nome/telefone hoje é feita pelo suporte.
3. **Incidente de segurança** (vazamento, invasão): avisar a ANPD e os afetados em até 3 dias úteis (Resolução CD/ANPD nº 15/2024). Formulário no site da ANPD.
4. **Alterou a política?** Atualize `PRIVACY_POLICY_VERSION` e `PRIVACY_POLICY_UPDATED_LABEL` em `src/lib/privacy/policy.ts`.
5. Por ser agente de pequeno porte (Resolução CD/ANPD nº 2/2022), a atlética não é obrigada a nomear um encarregado formal, mas precisa manter o canal de contato.

> Este texto não substitui revisão jurídica. Se a atlética tiver CNPJ, vale incluir na política.
