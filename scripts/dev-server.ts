import { execSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { startEmbeddedPostgres } from "./embedded-pg-helper";

async function main() {
  const pg = await startEmbeddedPostgres({
    dataDir: ".embedded-pg/dev",
    port: 5433,
    dbName: "atletica_delirio",
    persistent: true,
  });

  const env = {
    ...process.env,
    DATABASE_URL: pg.databaseUrl,
    APP_ENV: process.env.APP_ENV ?? "homologation",
    PAYMENT_MODE: process.env.PAYMENT_MODE ?? "homologation",
    EMAIL_MODE: process.env.EMAIL_MODE ?? "outbox",
    APP_BASE_URL: process.env.APP_BASE_URL ?? "http://localhost:3100",
    // Sem AUTH_SECRET definido, gera um segredo aleatório só para esta execução local
    AUTH_SECRET: process.env.AUTH_SECRET ?? randomBytes(32).toString("hex"),
  };

  execSync("npx prisma migrate deploy", { env, stdio: "inherit" });
  execSync("npx tsx prisma/seed-dev.ts", { env, stdio: "inherit" });

  console.log(`\nPostgreSQL local ativo em ${pg.databaseUrl}`);
  console.log("Iniciando servidor Next.js em http://localhost:3100 ...\n");

  const nextProc = spawn("npx", ["next", "dev", "-p", "3100"], {
    env,
    stdio: "inherit",
    shell: true,
  });

  const shutdown = async () => {
    nextProc.kill("SIGTERM");
    await pg.stop();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
