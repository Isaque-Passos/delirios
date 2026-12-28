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

A homologação roda no **Preview** do projeto `delirio` na Vercel, com variáveis restritas à branch testada. O banco é outro projeto do Supabase (`delirio-homologacao`), e os e-mails só são registrados no banco.

1. **Variáveis:** em Settings > Environment Variables, escolha Preview e a branch, e preencha as de [`.env.homologacao.example`](../.env.homologacao.example). `MP_ACCESS_TOKEN` é o Access Token de **teste**. Nunca use a `DATABASE_URL` nem o `AUTH_SECRET` de produção.
2. **Endereço estável:** use o da branch, no formato `https://delirio-git-NOME-DA-BRANCH-maple-help.vercel.app`, e não o de um deploy específico, que muda a cada build. É o valor de `APP_BASE_URL`.
3. **Acesso do Mercado Pago:** os Previews são protegidos por login da Vercel. Em Settings > Deployment Protection, crie um segredo em **Protection Bypass for Automation**. Ele libera qualquer Preview do projeto: não publique e revogue depois da homologação.
4. **Webhook:** em [Suas integrações](https://www.mercadopago.com.br/developers/panel/app), abra a aplicação e, em Webhooks, na aba de **teste**, cadastre o endereço abaixo, marque **Order (Mercado Pago)** e salve. Copie a assinatura secreta para `MP_WEBHOOK_SECRET`, no Preview da branch.
   ```
   https://ENDEREÇO-DA-BRANCH/api/payments/webhook/mercadopago?x-vercel-protection-bypass=SEGREDO
   ```
5. **Administrador:** defina `SEED_ADMIN_EMAIL` e `SEED_ADMIN_PASSWORD` no Preview da branch. Não rode `db:seed:dev` em um endereço público, porque as senhas dele estão neste repositório.
6. Faça um novo deploy da branch: variáveis novas só valem em deploys novos. O build cria as tabelas. Depois, entre no painel, confira o quadro "Pix pelo Mercado Pago" e cadastre um evento de teste.

**Teste automático da API real:** com `MP_HOMOLOG_ON_BUILD=true` no Preview da branch, o build executa `scripts/homolog-mercadopago.ts` e mostra o resultado no log, sem o token sair da Vercel. Ele cria, repete, busca, cancela, aprova e reembolsa orders de teste e confere pedido, ingresso e estoque no banco de homologação.

Limites do ambiente de teste, vistos em 28/12/2026:

- O QR Code de teste não pode ser pago em um banco. A aprovação vem do primeiro nome `APRO`.
- A order nova leva alguns segundos para aparecer na busca por referência. Se a resposta da criação se perder nesse intervalo, repetir com a mesma chave devolve a mesma order.
- Recusa e pagamento tardio não foram provocados neste ambiente: só os testes automatizados, com a API simulada, cobrem esses casos.

Para rodar no computador:

```sh
cp .env.homologacao.example .env.homologacao   # preencha
npx tsx --env-file=.env.homologacao scripts/homolog-mercadopago.ts
```

O script se recusa a rodar com `APP_ENV=production` ou credenciais declaradas como de produção.

Roteiro no site de homologação:

| Caso | Como fazer | Esperado |
| --- | --- | --- |
| Aprovação | Comprar com o primeiro nome `APRO` | Pedido pago e um ingresso |
| Aviso repetido | Em Webhooks, usar Simular com o ID da order (`ORD...`) | Continua um ingresso |
| Expiração e cancelamento | Comprar com outro nome e esperar a reserva vencer | Pedido expirado, order cancelada, vaga devolvida |
| Reembolso | Pedir o cancelamento da compra aprovada e aprovar no painel | Order `refunded`, ingresso reembolsado |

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

### Reversão

- **Parar de vender:** desmarque as vendas no painel, ou defina `SALES_ENABLED=false` e faça um novo deploy. Mantenha `PAYMENT_MODE=mercadopago` e as variáveis `MP_*`: pagamentos em aberto, webhooks e reembolsos continuam funcionando.
- **Não volte o código para a API de Payments depois da primeira cobrança real.** A versão antiga procura as cobranças pelo ID de pagamento e não consegue consultar, cancelar nem reembolsar uma order. Prefira corrigir para a frente.
- **Se voltar o código for inevitável:** pare as vendas e espere as reservas vencerem (15 minutos) e as cobranças pendentes expirarem no Mercado Pago (30 minutos). Pagamentos já feitos continuam pagos no site; estornos deles passam a ser feitos no painel do Mercado Pago.
- **Banco:** não desfaça a migration. A coluna é opcional, a versão antiga a ignora, e apagá-la perderia a ligação com as orders.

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
