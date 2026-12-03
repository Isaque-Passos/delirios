import EmbeddedPostgres from "embedded-postgres";
import fs from "node:fs/promises";
import path from "node:path";

export interface EmbeddedPgHandle {
  databaseUrl: string;
  port: number;
  stop: () => Promise<void>;
}

export async function startEmbeddedPostgres(options?: {
  dataDir?: string;
  port?: number;
  dbName?: string;
  persistent?: boolean;
}): Promise<EmbeddedPgHandle> {
  const port = options?.port ?? 5433;
  const dbName = options?.dbName ?? "atletica_delirio";
  const dataDir = path.resolve(
    process.cwd(),
    options?.dataDir ?? ".embedded-pg/dev"
  );
  const cleanupOnStop = options?.persistent === false;

  if (cleanupOnStop) {
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => undefined);
  }

  // Sempre passa persistent: true para evitar rmdir assíncrono não controlado pelo pacote no Windows
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    user: "delirio",
    password: "delirio_dev_password",
    port,
    persistent: true,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
  });

  await pg.initialise();
  await pg.start();

  try {
    await pg.createDatabase(dbName);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!msg.includes("already exists")) {
      throw err;
    }
  }

  const databaseUrl = `postgresql://delirio:delirio_dev_password@127.0.0.1:${port}/${dbName}?schema=public`;

  return {
    databaseUrl,
    port,
    stop: async () => {
      await pg.stop();
      if (cleanupOnStop) {
        await new Promise((r) => setTimeout(r, 250));
        await fs
          .rm(dataDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })
          .catch(() => undefined);
      }
    },
  };
}
