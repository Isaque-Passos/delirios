# Custos Previstos, Limites e Pendências para Abrir Vendas

## 1. Relação de Serviços, Moedas, Limites e Excedentes (Referência: até R$ 100/mês)

Os valores abaixo refletem referências públicas pesquisadas em dezembro/2026 e estão sujeitos à cotação cambial (EUR/USD para BRL), IOF de cartão internacional e reajustes dos provedores. **Nenhum serviço foi contratado nem o domínio foi adquirido.**

| Serviço | Opção de referência | Valor na moeda de origem | Estimativa em BRL | Limites e possíveis excedentes |
| --- | --- | --- | --- | --- |
| **Domínio anual (`delirio.com.br`)** | Registro.br | **R$ 40,00 / ano** | **~R$ 3,33 / mês** | Verificar disponibilidade real antes da compra e divulgação. |
| **Hospedagem + Banco PostgreSQL** | **Opção A (recomendada):** VPS Linux única (ex.: Hetzner CX22 — 2 vCPU, 4 GB RAM, 40 GB NVMe, 20 TB tráfego) ou VPS nacional | **€ 3,79 / mês** (Hetzner EU) ou **R$ 45–80 / mês** (VPS nacional) | **~R$ 24–28/mês** (+ câmbio/IOF) ou **R$ 45–80/mês** | Sem hibernação; 20 TB de tráfego supera com folga festas de ~100 ingressos. Exige apenas manter disco monitorado e backups off-site. |
| **Alternativa PaaS (caso evite gerenciar VPS)** | Railway Hobby ou Render Starter + Render Postgres | **US$ 5/mês** (Railway) ou **US$ 13/mês** (Render Web US$ 7 + PG US$ 6) | **~R$ 30–85/mês** (+ câmbio/IOF) | **Railway:** inclui US$ 5 de crédito; tráfego/CPU acima disso cobra excedente por uso. **Render:** disco é efêmero sem Disk pago (`US$ 0,25/GB/mês`), exigindo adaptar uploads para R2/S3. |
| **Armazenamento externo (backups / mídias)** | Cloudflare R2 (ou disco da VPS + R2 para backup) | **US$ 0** até 10 GB/mês | **R$ 0** (dentro da cota gratuita) | Excedente de armazenamento: US$ 0,015/GB/mês. |
| **E-mails transacionais** | **Resend Free** ou **Brevo Free** (ou SMTP pago) | **US$ 0** na faixa gratuita | **R$ 0** dentro do limite diário | **Atenção ao limite diário:** o Resend Free libera 3.000/mês, mas trava em **100 e-mails/dia** (sem excedente automático até 00:00 UTC). Uma abertura de lote para 100 pessoas (links mágicos + confirmações + suportes) pode superar 100 envios no mesmo dia; preferir **Brevo (300/dia)** ou plano pago (**Resend Pro a US$ 20/mês**, inviável dentro de R$ 100/mês sozinho). |
| **Taxas de pagamento Pix** | Mercado Pago Pix | Tarifa percentual por transação aprovada (em BRL) | Variável conforme venda | Confirmar taxa vigente diretamente na conta recebedora antes da definição final do preço dos lotes e produtos. |
| **Desenvolvimento e manutenção** | Conforme acordo com a equipe técnica | Em BRL | Fora do custo mensal de infra | Prever revisão de dependências e acompanhamento na abertura do primeiro evento. |

### Síntese Orçamentária
- **Cenário recomendado (VPS única + PostgreSQL + Registro.br + R2 backup + Brevo 300/dia):** entre **~R$ 28 e R$ 84/mês** (dependendo de VPS europeia em EUR ou nacional em BRL), **mantendo-se abaixo de R$ 100/mês** em custos fixos (excluindo tarifas variáveis por Pix aprovado).
- **Atenção:** não há garantia de gratuidade permanente em provedores externos; planos gratuitos que hibernam (ex.: Render Free, Neon Free após 5 min) são inadequados para portaria e recepção imediata de webhooks Pix.

---

## 2. Pendências Obrigatórias Antes de Abrir Vendas Reais

1. **Conta recebedora e definição CPF/CNPJ:** definir titular responsável, aprovar conta no Mercado Pago (ou provedor escolhido) e configurar `MP_CREDENTIALS`, `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET` e `MP_RECEIVING_ACCOUNT_ID`.
2. **Domínio `delirio.com.br`:** verificar disponibilidade, registrar e apontar DNS com HTTPS ativo.
3. **Hospedagem de produção:** escolher e contratar servidor compatível com Node.js + PostgreSQL (a hospedagem atual no Sites é estática e não suporta o backend).
4. **Dados definitivos da Calourada de Biomedicina:** confirmar data, horário, local, capacidade, lotes e regras (atualmente mantida em rascunho).
5. **Catálogo real da loja:** aprovar fotos finais, preços, variantes e quantidades iniciais (os itens conceituais seguem bloqueados para venda).
6. **Entrega em Araxá/MG:** aprovar taxa fixa, prazo estimado e ativar `deliveryConfigReady` no painel (sem isso, o checkout de produtos fica bloqueado).
7. **Regras comerciais de cancelamento e textos legais:** aprovar política de cancelamento/reembolso, política de privacidade e canal oficial de atendimento além de `@atleticadelirio_`.
8. **Lista da diretoria e história institucional:** preencher via `/admin` na aba Institucional.
9. **Meta de lançamento (fim de dezembro/2026):** com data atual em **03/12/2026**, manter vendas reais desativadas até conclusão das pendências externas e validação ponta a ponta em homologação/sandbox com a conta recebedora real.
