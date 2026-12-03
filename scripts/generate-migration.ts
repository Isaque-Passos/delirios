import { execSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { startEmbeddedPostgres } from "./embedded-pg-helper";

async function main() {
  const pg = await startEmbeddedPostgres({
    dataDir: ".embedded-pg/mig-tmp",
    port: 5434,
    dbName: "atletica_delirio",
    persistent: false,
  });

  try {
    const migrationsDir = path.resolve(process.cwd(), "prisma/migrations/20261203000000_init");
    await fs.mkdir(migrationsDir, { recursive: true });
    const migrationFile = path.join(migrationsDir, "migration.sql");

    const diffSql = execSync(
      "npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script",
      {
        env: { ...process.env, DATABASE_URL: pg.databaseUrl },
        encoding: "utf-8",
      }
    );

    const constraintsSql = `
-- Integridade financeira e de estoque garantida diretamente no PostgreSQL
ALTER TABLE "TicketLot"
  ADD CONSTRAINT "chk_ticket_lot_non_negative"
  CHECK (
    "priceCents" >= 0
    AND "quantityTotal" >= 0
    AND "quantityReserved" >= 0
    AND "quantitySold" >= 0
    AND ("quantityReserved" + "quantitySold") <= "quantityTotal"
  );

ALTER TABLE "ProductVariant"
  ADD CONSTRAINT "chk_product_variant_non_negative"
  CHECK (
    "priceCents" >= 0
    AND "stockAvailable" >= 0
    AND "stockReserved" >= 0
  );

ALTER TABLE "Order"
  ADD CONSTRAINT "chk_order_amounts_non_negative"
  CHECK (
    "subtotalCents" >= 0
    AND "deliveryFeeCents" >= 0
    AND "totalCents" >= 0
  );
`;

    await fs.writeFile(migrationFile, diffSql + "\n" + constraintsSql, "utf-8");

    execSync("npx prisma migrate deploy", {
      env: { ...process.env, DATABASE_URL: pg.databaseUrl },
      stdio: "inherit",
    });

    execSync("npx tsx prisma/seed-dev.ts", {
      env: { ...process.env, DATABASE_URL: pg.databaseUrl },
      stdio: "inherit",
    });

    console.log("Migration e seed verificados contra PostgreSQL 17 real!");
  } finally {
    await pg.stop();
    await fs.rm(path.resolve(process.cwd(), ".embedded-pg/mig-tmp"), {
      recursive: true,
      force: true,
    }).catch(() => undefined);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
