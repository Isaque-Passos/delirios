# Manual Curto — Administração e Portaria (Atlética Delírio)

Este guia resume a operação diária da plataforma sem editar código.

---

## 1. Painel Administrativo (`/admin`)

Acesse `/entrar` com uma conta de perfil `ADMIN` para liberar o link **Painel Admin**.

### Indicadores da Tela Inicial
- **Ingressos vendidos:** total de ingressos válidos e já utilizados (exclui cancelados/reembolsados).
- **Pedidos pagos / Receita bruta:** calculados somente sobre pedidos confirmados no banco.
- **Reembolsos / Estoque baixo / Chamados pendentes / Reconciliações:** alertas operacionais em tempo real.

### Como operar Eventos e Lotes (aba **Eventos & Lotes**)
1. Cadastre o evento (ex.: nome, descrição, local em Araxá/MG, data/hora e **capacidade total**).
2. Deixe em **Rascunho** enquanto data, local ou regras não estiverem confirmados (ex.: Calourada de Biomedicina).
3. Adicione os lotes com nome, preço (em R$), quantidade total e limite por pedido.
4. Quando tudo estiver confirmado, clique em **Publicar e abrir vendas**. Você pode pausar ou reabrir vendas a qualquer momento.
5. Para baixar a lista de ingressos emitidos para conferência, clique em **Exportar ingressos (CSV)**.

### Como operar Produtos e Estoque Integrado (aba **Produtos & Estoque**)
- Itens conceituais aparecem como `CONCEITO` e **não permitem compra**.
- Para colocar um produto real à venda: envie a foto (JPEG, PNG ou WEBP até 2 MB), cadastre o produto como **Ativo** e adicione as variantes (SKU, tamanho/cor, preço e estoque inicial).
- Para corrigir estoque físico (perda, brinde, reposição), use o botão **Ajustar** na variante informando a variação (`+5` ou `-2`) e o **motivo obrigatório**. O sistema impede estoque negativo e registra responsável e data.

### Como operar Entregas e Reconciliação (aba **Pedidos & Entregas**)
- Entregas funcionam apenas dentro de **Araxá/MG**.
- Atualize o status manualmente conforme a etapa: `Aguardando preparação` -> `Em preparação` -> `Saiu para entrega` -> `Entregue`.
- Se algum pagamento Pix chegar após o vencimento da reserva, o pedido entra em **Reconciliação** (`NEEDS_RECONCILIATION`) sem liberar estoque acima do disponível. Use **Estornar pagamento tardio** para devolver o valor ao comprador.

### Cancelamentos, Reembolsos e Devolução Física (aba **Cancelamentos & Reembolsos**)
1. Avalie a solicitação do comprador e clique em **Aprovar e reembolsar** ou **Recusar**.
2. Em pedidos de produtos, **reembolsar não devolve automaticamente a peça ao estoque vendável**: confirme fisicamente a chegada do item em **Confirmar devolução física no estoque** apenas se o produto retornar em condições de revenda.

### Configurações e Textos Institucionais (aba **Institucional & Regras**)
- Atualize Instagram, e-mail oficial, resumo, história, taxa/prazo de entrega em Araxá e libere a loja apenas quando taxa e prazo estiverem definidos.

---

## 2. Portaria do Evento (`/portaria`)

### Pré-requisito de Operação
> **Conexão com a internet obrigatória:** a portaria do MVP valida cada QR Code diretamente no servidor PostgreSQL para garantir que o mesmo ingresso não entre duas vezes, mesmo com dois celulares lendo ao mesmo tempo.

### Passo a passo na entrada
1. Acesse `/entrar` com usuário `DOORKEEPER` (vinculado ao evento) ou `ADMIN`.
2. Selecione o evento correto no topo da tela `/portaria`.
3. Toque em **Ler QR Code pela câmera** (autorize o acesso à câmera no navegador) **ou** digite o código (`DL-XXXX-XXXX`) no campo manual.
4. Ao ler pela câmera, o sistema faz primeiro uma **consulta não-destrutiva** (não consome o ingresso).
5. Confira o resultado:
   - **VALID (verde):** toque em **Confirmar entrada na portaria** para registrar entrada, horário e operador.
   - **ALREADY_USED:** ingresso já validado anteriormente (mostra horário da primeira entrada).
   - **WRONG_EVENT:** ingresso pertence a outro evento.
   - **CANCELLED / REFUNDED:** entrada bloqueada.
   - **NOT_FOUND:** código inexistente.
