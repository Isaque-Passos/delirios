# Atlética Delírio — Plataforma Oficial (Biomedicina · UNIARAXÁ)

Plataforma web completa da **Atlética Delírio** (curso de Biomedicina do UNIARAXÁ, Araxá/MG) para divulgação de festas e encontros, venda de ingressos com QR Code individual via Pix, portaria online com validação atômica, loja com estoque integrado, entregas locais em Araxá/MG, área do comprador, chamados de suporte, cancelamentos/reembolsos e painel administrativo.

> **Estado atual:** **Homologação** (`APP_ENV=homologation`, `SALES_ENABLED=false`). Vendas reais permanecem desativadas até definição da conta recebedora, credenciais do provedor Pix, regras comerciais e domínio definitivo.

---

## Stack Principal

- **Next.js (App Router) + TypeScript** (`output: "standalone"`)
- **PostgreSQL 17 + Prisma ORM** (migrations, transações com `SELECT ... FOR UPDATE`, constraints `CHECK` no banco)
- **Validação:** Zod
- **Autenticação:** Cookie `HttpOnly` assinado (`jose` HS256) + sessão revogável em PostgreSQL + hash de senha `bcryptjs` + link temporário de acesso por e-mail (expiração 15 min, uso único)
- **Pagamentos Pix:** Gateway encapsulado para a **API de Orders do Mercado Pago** (com `X-Idempotency-Key`, validação `x-signature` HMAC-SHA256 e reembolso idempotente) + **simulador interno**, que não testa a API do Mercado Pago ([como homologar](docs/pagamentos-e-notificacoes.md#homologação-isolada-com-o-mercado-pago))
- **QR Code & Câmera:** `qrcode` (geração sem dados pessoais) + `html5-qrcode` (leitura pela câmera na portaria com alternativa manual)
- **E-mail transacional:** Encapsulado (`outbox` / `smtp` via Nodemailer / `resend`) com registro persistido em `EmailLog`
- **Testes:** Vitest (integração e concorrência contra PostgreSQL real) + Playwright (E2E desktop e mobile)

---

## Como Instalar e Executar Localmente

### 1. Instalar dependências
```sh
npm install
```

### 2. Configurar variáveis de ambiente
Copie `.env.example` para `.env` e ajuste os valores conforme necessário:
```sh
cp .env.example .env
```

### 3A. Executar com PostgreSQL via Docker Compose (recomendado quando Docker estiver disponível)
```sh
docker compose up -d
npx prisma migrate deploy
npx tsx prisma/seed-dev.ts
npm run dev
```
Acesse `http://localhost:3100`.

### 3B. Executar localmente sem Docker (usando PostgreSQL 17 embutido para desenvolvimento)
```sh
npm run dev:homolog
```
Este comando inicializa automaticamente um servidor PostgreSQL 17 local em `.embedded-pg/dev`, aplica as migrations (`prisma migrate deploy`), executa `prisma/seed-dev.ts` e inicia o Next.js em `http://localhost:3100`.

### Contas de Homologação (`prisma/seed-dev.ts` — bloqueadas em produção)
- **Administrador:** `admin@delirio.local` / `DelirioHomolog!2026`
- **Portaria:** `portaria@delirio.local` / `DelirioHomolog!2026`
- **Comprador:** `comprador@delirio.local` / `DelirioHomolog!2026`

> **Produção (`prisma/seed.ts`):** nunca cria senhas padrão nem produtos/eventos fictícios. Para criar o primeiro administrador em produção, passe `SEED_ADMIN_EMAIL` e `SEED_ADMIN_PASSWORD` (mínimo 10 caracteres) ao rodar `npm run db:seed`.

---

## Criar o Banco de Dados em Produção/Homologação

Há dois caminhos. Use **um** deles em um banco PostgreSQL vazio (Neon, Vercel Postgres, Supabase etc.).

### Caminho A: automático no deploy da Vercel (recomendado)
Se a Vercel já guarda a conexão de sessão do Supabase (porta 5432) como segredo em `DATABASE_URL`, mantenha esse valor e defina `SUPABASE_TRANSACTION_POOLER=true` em produção. O site usa a porta 6543 com `pgbouncer=true` e `connection_limit=1`. As migrações e o seed continuam na porta 5432, sem necessidade de duplicar a senha em `DIRECT_URL`. Faça um novo deploy ao alterar a configuração.

Para configurar as URLs separadamente, deixe `SUPABASE_TRANSACTION_POOLER` desativado e siga as instruções abaixo.

A Vercel usa o script `vercel-build`, que roda `prisma migrate deploy` e o seed antes do `next build` sempre que `DATABASE_URL` existir. Basta configurar no projeto da Vercel:

- `DATABASE_URL`: conexão do banco usada pelo site. No Supabase, use o pooler em modo **transaction** (porta `6543`) e coloque `?pgbouncer=true&connection_limit=1` no final, senão o site estoura o limite de conexões (`EMAXCONNSESSION`).
- `DIRECT_URL`: conexão usada só no build para as migrations e o seed. No Supabase, use o pooler em modo **session** (porta `5432`). Se não existir, o build usa a `DATABASE_URL`.
- `AUTH_SECRET`: 32+ caracteres aleatórios
- `APP_ENV=homologation`, `APP_BASE_URL`, `PAYMENT_MODE=homologation`, `SALES_ENABLED=false`
- Opcional, para criar o primeiro admin: `SEED_ADMIN_EMAIL` e `SEED_ADMIN_PASSWORD` (mínimo 10 caracteres). Depois do primeiro deploy, pode remover.

Em seguida, faça um **Redeploy**.

### Caminho B: colar SQL no editor do provedor
1. Execute [`prisma/setup/criar-banco.sql`](prisma/setup/criar-banco.sql) inteiro, uma vez. Ele cria as tabelas, registra as migrations do Prisma e grava os dados base.
2. Edite e execute [`prisma/setup/criar-admin.sql`](prisma/setup/criar-admin.sql) com o seu e-mail e senha. A senha é gravada como hash bcrypt.

Quando uma migration nova for criada, gere o SQL de novo com `npm run db:setup-sql` (precisa de um `DATABASE_URL` apontando para um banco de testes vazio).

---

## Testes Automatizados

### Testes de Integração e Concorrência (Vitest + PostgreSQL 17 real)
```sh
npm test
```

### Testes End-to-End no Navegador (Playwright + Chromium)
```sh
npm run test:e2e
```

---

## Imagens do Painel (Supabase Storage)

Na Vercel o disco do servidor não guarda arquivos, então as imagens enviadas pelo painel
precisam ir para o Supabase Storage:

1. No Supabase, crie um bucket **privado** chamado `uploads` (Storage › New bucket).
2. Na Vercel, defina `SUPABASE_URL` (ex.: `https://<projeto>.supabase.co`) e
   `SUPABASE_SERVICE_ROLE_KEY` (Project Settings › API Keys › secret/service_role). Opcional:
   `SUPABASE_STORAGE_BUCKET` (padrão `uploads`).

As imagens continuam servidas por `/api/uploads/<nome>`; sem essas variáveis o sistema usa a pasta
local `UPLOAD_DIR` (bom para desenvolvimento).

## Estratégia de Atualização de Disponibilidade

- A proteção contra venda acima do estoque/capacidade ou dupla entrada na portaria reside integralmente no **PostgreSQL** (`SELECT ... FOR UPDATE`, atualização condicional atômica e restrições `CHECK`).
- Páginas públicas e APIs de eventos, produtos e acompanhamento de pedido usam carregamento dinâmico (`force-dynamic` / `no-store`) com liberação automática de reservas Pix vencidas (`releaseExpiredReservations()`).
- Na tela de pagamento Pix (`/pedidos/[id]`), um polling curto a cada 4 segundos atualiza o status assim que o webhook confirma o pagamento.

---

## Preservação do Protótipo Anterior e Divergência `.openai/hosting.json`

- A versão estática inicial está preservada na branch Git `legacy-static-v0` (tag `v0-static-prototype`, commit `f8e5554`) e no diretório `legacy-static/`.
- As artes originais em `assets/` foram preservadas sem alteração e replicadas byte a byte em `public/assets/`.
- A divergência identificada em `.openai/hosting.json` (`"directory": "dist"` com arquivos na raiz) e a incompatibilidade do Sites estático com Next.js + PostgreSQL estão documentadas em [docs/arquitetura-e-hospedagem.md](docs/arquitetura-e-hospedagem.md).

---

## Documentação Adicional

- [Diagnóstico, Arquitetura e Análise de Hospedagem](docs/arquitetura-e-hospedagem.md)
- [Pagamentos Pix, Notificações e Implantação](docs/pagamentos-e-notificacoes.md)
- [Manual do Administrador e da Portaria](docs/manual-admin-e-portaria.md)
- [Backup e Restauração](docs/backup-e-restauracao.md)
- [Custos Previstos e Pendências para Abrir Vendas](docs/custos-e-pendencias.md)
