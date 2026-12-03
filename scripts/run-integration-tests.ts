import { execSync, spawnSync } from "node:child_process";
import path from "node:path";
import { startEmbeddedPostgres, type EmbeddedPgHandle } from "./embedded-pg-helper";

async function main() {
  const externalDb = process.env.TEST_DATABASE_URL;
  let pgHandle: EmbeddedPgHandle | null = null;

  let databaseUrl: string;
  if (externalDb) {
    databaseUrl = externalDb;
  } else {
    pgHandle = await startEmbeddedPostgres({
      dataDir: ".embedded-pg/vitest",
      port: 5435,
      dbName: "delirio_test",
      persistent: false,
    });
    databaseUrl = pgHandle.databaseUrl;
  }

  const testEnv: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    NODE_ENV: "test",
    APP_ENV: "homologation",
    PAYMENT_MODE: "homologation",
    EMAIL_MODE: "outbox",
    AUTH_SECRET: "test-auth-secret-atletica-delirio-32-chars",
    MP_WEBHOOK_SECRET: "test-mp-webhook-secret-atletica-delirio-32",
    APP_BASE_URL: "http://127.0.0.1:3105",
  };

  try {
    execSync("npx prisma migrate deploy", {
      env: testEnv,
      stdio: "inherit",
    });

    const vitestBin = path.resolve(
      process.cwd(),
      process.platform === "win32" ? "node_modules/.bin/vitest.cmd" : "node_modules/.bin/vitest"
    );

    const res = spawnSync(vitestBin, ["run"], {
      env: testEnv,
      stdio: "inherit",
      shell: process.platform === "win32",
    });

    process.exitCode = res.status ?? 1;
  } finally {
    if (pgHandle) {
      await pgHandle.stop();
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
