# Diagnóstico, Arquitetura e Análise de Hospedagem — Atlética Delírio

Data da revisão: 03/12/2026  
Projeto: Plataforma da **Atlética Delírio** (Biomedicina — UNIARAXÁ, Araxá/MG)

---

## 1. Diagnóstico do Protótipo Existente e Resolução de Divergência

### Inventário e Preservação
- Versão estática original preservada integralmente na branch Git `legacy-static-v0` (tag `v0-static-prototype`, commit `f8e5554`) e em `legacy-static/`.
- Artes originais (`assets/escudo.jpg`, `assets/logo-delirios.png`, `assets/mascote.jpg`) preservadas sem edição e replicadas byte a byte em `public/assets/`.
- Backup pré-existente fora do repositório: `C:\Users\Isaque\Desktop\delirios\delirios-deploy.tar.gz`.

### Divergências Identificadas e Tratamento
1. **Divergência `.openai/hosting.json` (`dist` vs raiz):** o arquivo [.openai/hosting.json](file:///C:/Users/Isaque/Desktop/delirios/atletica-delirios/.openai/hosting.json) (`project_id: appgprj_6ae0f14be4b481918eba56ddcd765bcd`) define `"static": { "directory": "dist" }`, enquanto o protótipo inicial mantinha `index.html`, `styles.css`, `app.js` e `assets/` diretamente na raiz sem diretório `dist/`.
   - Os arquivos estáticos antigos foram movidos da raiz para `legacy-static/` para eliminar conflito com a aplicação Next.js.
   - O ambiente atual em `sunsetbuddy20.chatgpt.site` **não foi alterado nem republicado**, e o diretório `dist/` não deve receber build de Next.js SSR (que gera `.next/standalone`). Caso a diretoria opte futuramente por manter uma página estática temporária de aviso no Sites apontando para o novo domínio, basta gerar um build estático específico em `dist/` a partir de `legacy-static/` antes de publicar — sem misturar com o runtime da plataforma transacional.
2. **Nomenclatura:** padronizada para **Atlética Delírio** (singular, com acento), alinhada ao escudo oficial.
3. **Escopo institucional:** removidas todas as referências esportivas (quadra, arquibancada, torcida, jogos, esportes/treinos), mantendo foco exclusivo em festas, encontros e integração universitária.

---

## 2. Análise de Compatibilidade de Hospedagem

### 2.1 Verificação de Runtime e Capacidades Disponíveis
- **Hospedagem atual (Sites — `.openai/hosting.json`):** serve exclusivamente arquivos estáticos (`HTML`, `CSS`, `JS` e imagens a partir de `dist`). **Não** executa servidor Node.js contínuo, **não** disponibiliza PostgreSQL, **não** suporta Route Handlers (`/api/*`), **não** recebe webhooks Pix com assinatura HMAC e **não** executa transações atômicas de estoque ou portaria.
- **Runtime verificado para a plataforma (`package.json` / `next.config.ts`):** Next.js `15.5.29` em modo `output: "standalone"` (servidor Node.js contínuo em `.next/standalone/server.js`), Node.js `v24.18.0`, PostgreSQL `17.12` com transações `SELECT ... FOR UPDATE`, Prisma ORM e armazenamento local de uploads (`UPLOAD_DIR=./uploads`) + e-mail SMTP/API.

### 2.2 Comparativo: Manter Hospedagem Atual vs. Alternativas Compatíveis

| Cenário | Viabilidade | Adaptações Técnicas Necessárias | Custos e Riscos |
| --- | --- | --- | --- |
| **1. Manter apenas o Sites atual (estático)** | **Inviável** para os requisitos funcionais | Nenhuma adaptação estática resolve estoque concorrente, webhook Pix ou portaria segura sem backend e banco. | R$ 0 no Sites, porém não atende vendas, ingressos nem operação. |
| **2. Manter frontend no Sites (`dist/`) + contratar backend Node/PostgreSQL separado** | Viável apenas com reescrita pesada e **não recomendada** | Exigiria abandonar Server Components/SSR e rotas integradas do Next.js App Router, converter todo o frontend para SPA estática exportável em `dist/`, configurar CORS entre domínios distintos, trocar cookies `SameSite=Lax` de mesmo domínio e manter dois deploys separados. | **Não economiza custo**, pois ainda exige pagar servidor Node + PostgreSQL externos, adicionando complexidade operacional e falhas entre origens. |
| **3. Opção A (Recomendada): VPS Linux única + Docker/Coolify + PostgreSQL 17** | **Totalmente compatível** com a arquitetura atual | Usar `output: "standalone"`, proxy reverso HTTPS (Caddy ou Nginx) para câmera da portaria e webhooks, volume persistente para `./uploads` e rotina `pg_dump` com cópia off-site (ex.: Cloudflare R2). | Ex.: Hetzner CX22 (`€ 3,79/mês` ≈ R$ 24–28/mês + IOF/câmbio) ou VPS nacional equivalente (`~R$ 45–80/mês`). Sem hibernação e sem perda de disco local. |
| **4. Opção B: PaaS (Railway / Render) + PostgreSQL** | Compatível **com adaptações de disco** | **Obrigatório adaptar `src/lib/uploads/storage.ts` para Object Storage (Cloudflare R2 / S3)** caso o PaaS use sistema de arquivos efêmero (no Render Starter sem Disk pago, uploads locais são perdidos a cada deploy!). Também não usar tiers gratuitos que hibernam. | **Railway Hobby:** `US$ 5/mês` (inclui US$ 5 de crédito; excedente cobrado por uso). **Render:** Starter Web `US$ 7/mês` + Render Postgres `US$ 6/mês` = `US$ 13/mês` (~R$ 75–85/mês + IOF, fora Disk adicional de `US$ 0,25/GB/mês`). |
| **5. Opção C: Vercel + Neon Postgres (Serverless)** | Compatível **apenas no plano pago + R2** | Exige migrar `./uploads` para R2/S3 (filesystem serverless é efêmero) e atenção a pool de conexões/cold starts. Além disso, o plano **Vercel Hobby ($0)** é restrito a uso **não comercial**, inviabilizando vendas da atlética; o **Vercel Pro** custa **`US$ 20/usuário/mês`** (acima da referência de R$ 100/mês). Neon Free (`$0`, 100 CU-h/mês, 1 GB) hiberna após 5 min de inatividade. | Ultrapassa o orçamento de R$ 100/mês no plano comercial (`US$ 20+/mês`). |

### 2.3 Regras de Portabilidade e Separação de Ambientes
- A aplicação usa exclusivamente APIs padrão de Node.js + PostgreSQL (sem dependência proprietária do Sites ou de edge runtime específico).
- Todos os dados comerciais podem ser exportados via `/api/admin/export` (CSV de pedidos e ingressos) e `pg_dump` completo do PostgreSQL.
- **Não misturar ambientes:** credenciais, bancos e URLs de desenvolvimento/homologação ficam isolados da produção; enquanto a conta recebedora e o destino de hospedagem não forem alinhados, nenhuma migração de domínio ou produção é executada.

---

## 3. Arquitetura da Aplicação

```
src/
  app/                      # Rotas públicas, comprador, portaria, admin e API Route Handlers
  lib/
    auth/                   # Sessões em banco (cookie HttpOnly + JWS), bcryptjs, magic link expirável e definição de senha apenas autenticada
    db/                     # PrismaClient e travas SELECT ... FOR UPDATE
    orders/                 # Checkout separado (ingressos sem frete vs loja Araxá/MG) com reserva em banco
    payments/               # PixPaymentGateway (API de Orders do Mercado Pago + HomologationMockPixGateway, um simulador interno), idempotência em timeout e exigência estrita de APPROVED
    tickets/                # QR Code opaco (sem PII) e check-in atômico no servidor
    catalog/                # Produtos, variantes, estoque integrado e ajustes manuais auditados
    deliveries/             # Validação Araxá/MG, taxa/prazo configuráveis e status de entrega
    cancellations/          # Fluxo separado: solicitação -> decisão -> estorno idempotente -> devolução física independente
    support/                # Chamados vinculados a pedidos e histórico de mensagens
    email/                  # Transporte encapsulado (outbox / smtp / resend) + EmailLog resiliente
    uploads/                # Validação por magic bytes (JPEG/PNG/WEBP <= 2 MB) em disco persistente
    audit/                  # Rate limit em banco e AuditLog
```
