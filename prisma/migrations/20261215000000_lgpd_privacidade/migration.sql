-- LGPD: registro de ciência da Política de Privacidade e anonimização de conta a pedido do titular
ALTER TABLE "User" ADD COLUMN "privacyAcceptedAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "privacyPolicyVersion" TEXT;
ALTER TABLE "User" ADD COLUMN "anonymizedAt" TIMESTAMP(3);
