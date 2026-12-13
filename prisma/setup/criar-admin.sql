-- =====================================================================
-- Atlética Delírio — cria (ou promove) a conta de administrador.
-- 1. Troque SEU_EMAIL, SUA_SENHA (mínimo 10 caracteres) e o nome abaixo.
-- 2. Cole no editor SQL do provedor e execute.
-- A senha é gravada só como hash bcrypt (pgcrypto), o mesmo formato que o
-- site usa no login. Apague a senha do editor depois de rodar.
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

INSERT INTO "User" ("id", "name", "email", "passwordHash", "role", "active", "createdAt", "updatedAt")
VALUES (
  'adm_' || replace(gen_random_uuid()::text, '-', ''),
  'Administração Delírio',
  lower(trim('SEU_EMAIL')),
  crypt('SUA_SENHA', gen_salt('bf', 12)),
  'ADMIN',
  true,
  now(),
  now()
)
ON CONFLICT ("email") DO UPDATE
  SET "role" = 'ADMIN',
      "active" = true,
      "passwordHash" = EXCLUDED."passwordHash",
      "updatedAt" = now();
