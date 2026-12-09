/**
 * Gera prisma/setup/criar-banco.sql: um único script para colar no editor SQL do
 * provedor (Neon, Vercel Postgres, Supabase...) e criar o banco do zero, sem rodar
 * comandos no computador.
 *
 * Conteúdo: todas as migrations do Prisma em ordem + o registro delas na tabela
 * _prisma_migrations (para `prisma migrate deploy` continuar funcionando depois)
 * + os dados base do seed de produção (configurações, Calourada em rascunho e
 * produtos conceituais).
 *
 * Uso: DATABASE_URL apontando para um banco VAZIO de testes -> npx tsx scripts/generate-setup-sql.ts
 * (o script aplica migrations + seed nesse banco e exporta os dados base).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

const MIGRATIONS_DIR = path.resolve("prisma/migrations");
const OUTPUT = path.resolve("prisma/setup/criar-banco.sql");
const SEED_TABLES = ["SiteSettings", "Event", "Product"] as const;

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error("Defina DATABASE_URL apontando para um banco vazio de testes.");
  }

  execSync("npx prisma migrate deploy", { stdio: "inherit" });
  execSync("npx tsx prisma/seed.ts", { stdio: "inherit", env: { ...process.env, SEED_ADMIN_EMAIL: "", SEED_ADMIN_PASSWORD: "" } });

  const migrations = fs
    .readdirSync(MIGRATIONS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const parts: string[] = [
    "-- =====================================================================",
    "-- Atlética Delírio — criação completa do banco de dados (PostgreSQL 15+)",
    "-- Gerado por scripts/generate-setup-sql.ts. NÃO edite à mão.",
    "-- Cole TODO este arquivo no editor SQL do provedor e execute UMA vez,",
    "-- em um banco vazio. Depois, crie o administrador com",
    "-- prisma/setup/criar-admin.sql.",
    "-- =====================================================================",
    "",
    "BEGIN;",
    "",
  ];

  for (const name of migrations) {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8");
    parts.push(`-- ---------------------------------------------------------------------`);
    parts.push(`-- Migration ${name}`);
    parts.push(`-- ---------------------------------------------------------------------`);
    parts.push(sql.trim(), "");
  }

  parts.push(
    "-- ---------------------------------------------------------------------",
    "-- Registro das migrations (mesmo formato do Prisma) para que",
    "-- `prisma migrate deploy` reconheça o banco como já migrado.",
    "-- ---------------------------------------------------------------------",
    `CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
    "id"                    VARCHAR(36) PRIMARY KEY NOT NULL,
    "checksum"              VARCHAR(64) NOT NULL,
    "finished_at"           TIMESTAMPTZ,
    "migration_name"        VARCHAR(255) NOT NULL,
    "logs"                  TEXT,
    "rolled_back_at"        TIMESTAMPTZ,
    "started_at"            TIMESTAMPTZ NOT NULL DEFAULT now(),
    "applied_steps_count"   INTEGER NOT NULL DEFAULT 0
);`
  );
  for (const name of migrations) {
    const raw = fs.readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"));
    const checksum = crypto.createHash("sha256").update(raw).digest("hex");
    parts.push(
      `INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "started_at", "applied_steps_count") VALUES ('${crypto.randomUUID()}', '${checksum}', now(), '${name}', now(), 1);`
    );
  }
  parts.push("");

  const prisma = new PrismaClient();
  try {
    parts.push(
      "-- ---------------------------------------------------------------------",
      "-- Dados base (seed de produção): configurações, Calourada em rascunho e",
      "-- produtos conceituais. Nenhuma senha ou conta é criada aqui.",
      "-- ---------------------------------------------------------------------"
    );
    for (const table of SEED_TABLES) {
      const rows = await prisma.$queryRawUnsafe<Array<{ j: unknown }>>(
        `SELECT row_to_json(t) AS j FROM "${table}" t ORDER BY t."id"`
      );
      for (const row of rows) {
        const json = JSON.stringify(row.j).replace(/'/g, "''");
        parts.push(
          `INSERT INTO "${table}" SELECT * FROM json_populate_record(NULL::"${table}", '${json}') ON CONFLICT DO NOTHING;`
        );
      }
    }
  } finally {
    await prisma.$disconnect();
  }

  parts.push("", "COMMIT;", "");
  fs.mkdirSync(path.dirname(OUTPUT), { recursive: true });
  fs.writeFileSync(OUTPUT, parts.join("\n"));
  console.log(`Gerado ${path.relative(process.cwd(), OUTPUT)}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
