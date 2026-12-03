import { execSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { startEmbeddedPostgres } from "./embedded-pg-helper";

async function waitForServer(url: string, timeoutMs = 60_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Servidor Next.js não respondeu em ${url}`);
}

async function prepareStandaloneAssets() {
  const standaloneDir = path.resolve(process.cwd(), ".next/standalone");
  await fs.cp(path.resolve(process.cwd(), "public"), path.join(standaloneDir, "public"), {
    recursive: true,
    force: true,
  });
  await fs.cp(
    path.resolve(process.cwd(), ".next/static"),
    path.join(standaloneDir, ".next/static"),
    { recursive: true, force: true }
  );
}

async function main() {
  const buildEnv: NodeJS.ProcessEnv = {
    ...process.env,
    APP_ENV: "homologation",
    PAYMENT_MODE: "homologation",
    EMAIL_MODE: "outbox",
    APP_BASE_URL: "http://127.0.0.1:3105",
    AUTH_SECRET: "e2e-auth-secret-atletica-delirio-32-chars",
    MP_WEBHOOK_SECRET: "e2e-mp-webhook-secret-atletica-delirio-32",
  };

  if (process.env.SKIP_E2E_BUILD !== "1") {
    execSync("npx prisma generate", { env: buildEnv, stdio: "inherit" });
    execSync("npx next build", { env: buildEnv, stdio: "inherit" });
  }
  await prepareStandaloneAssets();

  const pg = await startEmbeddedPostgres({
    dataDir: ".embedded-pg/e2e",
    port: 5436,
    dbName: "delirio_e2e",
    persistent: false,
  });

  const env: NodeJS.ProcessEnv = {
    ...buildEnv,
    DATABASE_URL: pg.databaseUrl,
    PORT: "3105",
    HOSTNAME: "127.0.0.1",
  };

  let serverProc: ReturnType<typeof spawn> | null = null;
  try {
    execSync("npx prisma migrate deploy", { env, stdio: "inherit" });
    execSync("npx tsx prisma/seed-dev.ts", { env, stdio: "inherit" });

    const standaloneServer = path.resolve(process.cwd(), ".next/standalone/server.js");
    const pwBin = path.resolve(
      process.cwd(),
      process.platform === "win32" ? "node_modules/.bin/playwright.cmd" : "node_modules/.bin/playwright"
    );

    serverProc = spawn(process.execPath, [standaloneServer], {
      env,
      stdio: "inherit",
    });

    await waitForServer("http://127.0.0.1:3105/api/events");

    const pw = spawnSync(pwBin, ["test"], {
      env,
      stdio: "inherit",
      shell: process.platform === "win32",
    });

    process.exitCode = pw.status ?? 1;
  } finally {
    if (serverProc && serverProc.pid) {
      if (process.platform === "win32") {
        spawnSync("taskkill", ["/pid", String(serverProc.pid), "/T", "/F"], { stdio: "ignore" });
      } else {
        serverProc.kill("SIGTERM");
      }
    }
    await pg.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
