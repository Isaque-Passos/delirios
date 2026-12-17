import { expect, it } from "vitest";
import { runtimeDatabaseUrl } from "@/lib/db/runtime-url";

it("usa o pooler de transações no site e preserva a credencial e os demais parâmetros", () => {
  const session = "postgresql://postgres.ref:p%40ss%23@aws-1-test.pooler.supabase.com:5432/postgres?sslmode=require&connection_limit=8";
  const runtime = runtimeDatabaseUrl(session, true);
  expect(runtime).toBe("postgresql://postgres.ref:p%40ss%23@aws-1-test.pooler.supabase.com:6543/postgres?sslmode=require&connection_limit=1&pgbouncer=true");
  expect(runtimeDatabaseUrl(runtime, true)).toBe(runtime);
  expect(runtimeDatabaseUrl(session, false)).toBe(session);
});

it("mantém o Postgres local intacto e rejeita configuração incompatível sem expor a senha", () => {
  const local = "postgresql://user:example@localhost:5432/test";
  expect(runtimeDatabaseUrl(local, false)).toBe(local);
  expect(() => runtimeDatabaseUrl(local, true)).toThrow("exige uma URL do pooler");
  expect(() => runtimeDatabaseUrl("inválida", true)).toThrow("DATABASE_URL inválida");
});
