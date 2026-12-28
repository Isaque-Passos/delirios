# Pagamentos Pix, Notificações e Implantação

## 1. Configuração do Pix (Mercado Pago)

O gateway fica em `src/lib/payments/provider.ts`, com dois modos definidos por `PAYMENT_MODE`:

| Modo | O que faz | Testa o Mercado Pago? |
| --- | --- | --- |
| `homologation` (padrão) | Simulador interno (`HomologationMockPixGateway`). Gera QR Code falso e aprova, recusa ou expira por botões na página do pedido. Bloqueado com `APP_ENV=production` e `SALES_ENABLED=true`. | **Não** |
| `mercadopago` | API de Orders do Mercado Pago (Checkout Transparente), com credenciais de teste ou de produção. | Sim |

### Como funciona com a API de Orders

- **Criação:** `POST /v1/orders` com `X-Idempotency-Key`, `external_reference` (ID do pedido do site), valores em texto (`"40.00"`) e vencimento em duração ISO 8601 (`PT30M`). Repetir a tentativa envia o mesmo corpo com a mesma chave. Se o QR Code ainda não estiver pronto, o site espera alguns segundos e, na tentativa seguinte, retoma a mesma order.
- **Vencimento:** o mínimo do Mercado Pago é 30 minutos. O comprador vê o prazo da reserva (15 minutos por padrão) e a order é cancelada (`POST /v1/orders/{id}/cancel`) quando a reserva é liberada.
- **Confirmação:** webhook em `POST /api/payments/webhook/mercadopago`. O site valida `x-signature` com `MP_WEBHOOK_SECRET`, ignora o status escrito no aviso, consulta `GET /v1/orders/{id}` e confere valor da order, da transação e pago, `external_reference`, país e conta recebedora. Com a página do pedido aberta, o site também consulta sozinho, no máximo a cada 10 s.
- **Reembolso:** `POST /v1/orders/{id}/refund`, sem corpo para o valor total. Reembolso em processamento é concluído pelo webhook ou por "Sincronizar reembolsos" no painel.
- **Avisos repetidos ou de fora do site** recebem 200 e não mudam nada.

### Identificadores em `PaymentAttempt`

| Campo | Conteúdo |
| --- | --- |
| `orderId` | Pedido do site |
| `providerOrderId` | Order do Mercado Pago (`ORD...`) |
| `providerPaymentId` | Transação dentro da order (`PAY...`) |

`providerOrderId` fica vazio no simulador e em cobranças da antiga API de Payments. Essas cobranças antigas continuam legíveis, mas consulta e estorno delas são feitos no painel do Mercado Pago.

### Status

| Order / transação no Mercado Pago | Cobrança no site | Efeito no pedido |
| --- | --- | --- |
| `processed` + `accredited`, nos dois | `APPROVED` | Paga e emite, ou vai para reconciliação se a reserva já caiu |
| `created`, `processing`, `action_required` | `PENDING` | Nenhum |
| `failed` | `REJECTED` | Reserva mantida; o comprador gera outro Pix |
| `expired`, `failed` ou `canceled` com detalhe `expired` | `EXPIRED` | Reserva liberada |
| `canceled` | `CANCELLED` | Reserva mantida até o prazo |
| `refunded`, `partially_refunded`, `charged_back`, outros | `APPROVED` se já estava aprovada; senão `ERROR` | Conclui reembolsos pendentes; nunca libera ingresso |

Contestação (`charged_back`) não cancela ingressos sozinha: trate no painel do Mercado Pago.

### Homologação isolada com o Mercado Pago

Use um projeto separado na Vercel, com banco, segredos e webhook próprios. Os previews do projeto de produção não servem: a proteção de acesso da Vercel barra o webhook.

1. **Banco:** crie outro projeto no Supabase. Nunca use a `DATABASE_URL` de produção.
2. **Vercel:** importe este repositório de novo como outro projeto (ex.: `delirio-homologacao`) e preencha as variáveis de [`.env.homologacao.example`](../.env.homologacao.example) em Production. Para testar antes do merge, escolha a branch do PR em Settings > Environments > Production > Branch Tracking. O deploy cria as tabelas.
3. **Credenciais:** em [Suas integrações](https://www.mercadopago.com.br/developers/panel/app), abra a aplicação e copie o Access Token de **teste** para `MP_ACCESS_TOKEN`, com `MP_CREDENTIALS=test`.
4. **Webhook:** na aplicação, em Webhooks, aba de **teste**, cadastre `https://ENDEREÇO-DA-HOMOLOGAÇÃO/api/payments/webhook/mercadopago`, marque **Order (Mercado Pago)** e salve. Copie a assinatura secreta para `MP_WEBHOOK_SECRET`.
5. Faça um novo deploy e confira o quadro "Pix pelo Mercado Pago" em Admin > Configurações. Ele mostra o valor de `MP_RECEIVING_ACCOUNT_ID`.
6. Entre com o administrador criado por `SEED_ADMIN_EMAIL` e `SEED_ADMIN_PASSWORD` e cadastre um evento de teste. Não rode `db:seed:dev` em um endereço público, porque as senhas dele estão neste repositório.

Teste direto na API, sem banco nem site, no seu computador:

```sh
cp .env.homologacao.example .env.homologacao   # preencha as variáveis do Mercado Pago
npx tsx --env-file=.env.homologacao scripts/homolog-mercadopago.ts
```

O script cria, repete, consulta, busca, cancela, aprova e reembolsa orders de teste, e se recusa a rodar com credenciais de produção.

Roteiro no site de homologação:

| Caso | Como fazer | Esperado |
| --- | --- | --- |
| Aprovação | Comprar com o primeiro nome `APRO` | Pedido pago e um ingresso |
| Aviso repetido | Em Webhooks, usar Simular com o ID da order (`ORD...`) | Continua um ingresso |
| Expiração e cancelamento | Comprar com outro nome e esperar a reserva vencer | Pedido expirado, order cancelada, vaga devolvida |
| Reembolso | Pedir o cancelamento da compra aprovada e aprovar no painel | Order `refunded`, ingresso reembolsado |

Recusa e pagamento tardio são cobertos pelos testes automatizados.

### Como ativar em produção

1. Na conta que vai receber, cadastre uma chave Pix.
2. Na aplicação (Checkout Transparente, API de Orders), ative as credenciais de produção.
3. Em Webhooks, aba de **produção**, cadastre `https://seu-dominio/api/payments/webhook/mercadopago`, marque **Order (Mercado Pago)** e salve para gerar a assinatura secreta. O evento "Pagamentos" não é usado.
4. Na Vercel (Production), defina as variáveis e faça um novo deploy:
   - `PAYMENT_MODE=mercadopago`
   - `MP_CREDENTIALS=production`
   - `MP_ACCESS_TOKEN`: Access Token de produção
   - `MP_WEBHOOK_SECRET`: assinatura secreta de produção
   - `MP_RECEIVING_ACCOUNT_ID`: ID mostrado em Admin > Configurações > Pix pelo Mercado Pago
5. Confira o quadro "Pix pelo Mercado Pago" no painel.
6. Só para abrir as vendas: `RECEIVING_ACCOUNT_READY=true` e `SALES_ENABLED=true` na Vercel, novo deploy, e a opção de vendas no painel.

Sem qualquer uma das variáveis do passo 4, o checkout de produção fica fechado.

---

## 2. Configuração de E-mail Transacional

Encapsulado em `src/lib/email/mailer.ts` via `EMAIL_MODE`:
- `outbox`: apenas grava em `EmailLog` e imprime no log local (padrão seguro em desenvolvimento e testes; nunca envia mensagens reais para clientes).
- `smtp`: usa `nodemailer` com `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`.
- `resend`: usa API HTTP do Resend com `RESEND_API_KEY`. É o modo usado em produção.

Para ligar em produção: verificar o domínio em resend.com/domains (os registros DNS vão na zona do Registro.br), criar uma chave com permissão só de envio e definir na Vercel, em Production, `EMAIL_MODE=resend`, `EMAIL_FROM="Atlética Delírio <nao-responda@atleticadelirio.com.br>"` e `RESEND_API_KEY`. Depois, refazer o deploy. O plano grátis envia até 100 e-mails por dia e 3.000 por mês.

As respostas dos compradores vão para o e-mail oficial cadastrado em Configurações no painel. O link de login abre `/entrar/confirmar`, e só o clique no botão gasta o link, porque alguns provedores de e-mail abrem links sozinhos.

Falhas no provedor de e-mail são gravadas em `EmailLog` com status `FAILED` **sem cancelar ou perder a compra confirmada**.

---

## 3. Implantação em Produção (Next.js Standalone + PostgreSQL)

1. Provisionar servidor compatível (VPS Linux com Docker / Coolify / Caddy ou PaaS Node + PostgreSQL 17).
2. Definir `.env` completo com `AUTH_SECRET` forte (>= 32 caracteres aleatórios) e URL pública HTTPS (`APP_BASE_URL`).
3. Executar migrations antes de subir a nova versão:
   ```sh
   npx prisma migrate deploy
   npx tsx prisma/seed.ts
   ```
4. Gerar build standalone:
   ```sh
   npm run build
   ```
   Ou subir via container Docker usando `output: "standalone"` (`.next/standalone/server.js`), garantindo volume persistente para `./uploads` e banco PostgreSQL.
5. Criar a primeira conta administrativa com variáveis temporárias de ambiente (`SEED_ADMIN_EMAIL` e `SEED_ADMIN_PASSWORD` com 10+ caracteres) ao rodar `npm run db:seed`, sem deixar credenciais padrão em código ou repositório.
6. Confirmar HTTPS ativo (requisito obrigatório para câmera da portaria em celulares e webhooks do Mercado Pago).
