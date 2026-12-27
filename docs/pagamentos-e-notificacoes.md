# Pagamentos Pix, Notificações e Implantação

## 1. Configuração do Pix (Mercado Pago)

O sistema encapsula o gateway em `src/lib/payments/provider.ts` e suporta dois modos definidos por `PAYMENT_MODE`:

1. **`homologation` (padrão seguro enquanto não há conta recebedora):**
   - Usa `HomologationMockPixGateway` (`HOMOLOGATION_MOCK`).
   - Gera QR Code e Copia e Cola marcados como teste e valida webhooks assinados via `/api/payments/homologation/simulate` para homologação.
   - Bloqueado automaticamente caso `APP_ENV=production` e `SALES_ENABLED=true`.
2. **`mercadopago` (produção / sandbox Mercado Pago):**
   - Cria cobrança individual via `POST https://api.mercadopago.com/v1/payments` (`payment_method_id: "pix"`, `X-Idempotency-Key`, `external_reference`, `date_of_expiration`, `notification_url`).
   - Recebe notificações em `POST /api/payments/webhook/mercadopago`.
   - Valida o cabeçalho `x-signature` (`ts`, `v1`) + `x-request-id` + `data.id` via HMAC-SHA256 com `MP_WEBHOOK_SECRET` usando `crypto.timingSafeEqual`.
   - Consulta `GET /v1/payments/{id}` no provedor antes de confirmar qualquer pedido e confere moeda (`BRL`), `transaction_amount`, `external_reference` e `collector_id` (`MP_RECEIVING_ACCOUNT_ID`).
   - Executa reembolsos idempotentes via `POST /v1/payments/{id}/refunds` com `X-Idempotency-Key` e `X-Render-In-Process-Refunds: true`.

   - O Mercado Pago exige vencimento de no mínimo 30 minutos. A cobrança vence lá 31 minutos depois do fim da reserva e é cancelada (`PUT /v1/payments/{id}`) quando a reserva é liberada. O comprador vê o prazo da reserva.
   - Com a página do pedido aberta, o site também consulta o pagamento (no máximo a cada 10 s), para confirmar mesmo se o webhook falhar.
   - Avisos assinados que não são de pedidos do site recebem 200 e são ignorados.

### Como ativar o Mercado Pago
1. Na conta que vai receber, cadastre uma chave Pix.
2. Em [Suas integrações](https://www.mercadopago.com.br/developers/panel/app), crie uma aplicação e ative as credenciais de produção.
3. Em Webhooks > Configurar notificações, modo produção, cadastre `https://seu-dominio/api/payments/webhook/mercadopago` com o evento Pagamentos e salve para gerar a assinatura secreta.
4. Na Vercel (Production), defina as variáveis e faça um novo deploy:
   - `PAYMENT_MODE=mercadopago`
   - `MP_ACCESS_TOKEN`: Access Token de produção (tokens `TEST-` mantêm o checkout fechado em produção)
   - `MP_WEBHOOK_SECRET`: assinatura secreta do webhook
   - `MP_RECEIVING_ACCOUNT_ID`: ID da conta, mostrado em Admin > Configurações > Pix pelo Mercado Pago
5. Confira o quadro "Pix pelo Mercado Pago" no painel.
6. Só para abrir as vendas: `RECEIVING_ACCOUNT_READY=true` e `SALES_ENABLED=true` na Vercel, novo deploy, e a opção de vendas no painel.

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
