// Só o cliente do site usa o pooler de transações. O Prisma CLI e o seed
// continuam com a conexão de sessão original para executar as migrações.
export function runtimeDatabaseUrl(value: string | undefined, useTransactionPooler: boolean) {
  if (!useTransactionPooler) return value;

  let url: URL;
  try {
    url = new URL(value?.trim() ?? "");
  } catch {
    throw new Error("DATABASE_URL inválida para o pooler do Supabase.");
  }
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !url.hostname.endsWith(".pooler.supabase.com") ||
    !["", "5432", "6543"].includes(url.port)
  ) {
    throw new Error("SUPABASE_TRANSACTION_POOLER exige uma URL do pooler do Supabase.");
  }

  url.port = "6543";
  url.searchParams.set("pgbouncer", "true");
  url.searchParams.set("connection_limit", "1");
  return url.href;
}
