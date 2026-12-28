-- Order do Mercado Pago (ORD...) separada da transação (PAY..., em "providerPaymentId").
-- Fica NULL nas cobranças antigas da API de Payments e nas do simulador.
ALTER TABLE "PaymentAttempt" ADD COLUMN "providerOrderId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAttempt_provider_providerOrderId_key" ON "PaymentAttempt"("provider", "providerOrderId");
