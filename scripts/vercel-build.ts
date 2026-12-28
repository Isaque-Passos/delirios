/**
 * Build usado pela Vercel (script "vercel-build" do package.json).
 * Com DATABASE_URL definido, cria/atualiza as tabelas (prisma migrate deploy) e
 * grava os dados base (seed) antes do `next build`. Assim o banco fica pronto só
 * com as variáveis de ambiente, sem rodar comandos no computador.
 * O seed só cria o administrador se SEED_ADMIN_EMAIL e SEED_ADMIN_PASSWORD existirem.
 *
 * Supabase: o site (runtime) usa DATABASE_URL apontando pro pooler em modo
 * transaction (porta 6543, com ?pgbouncer=true&connection_limit=1). Migrations
 * não funcionam nesse modo, então se DIRECT_URL existir (conexão direta ou pooler
 * em modo session, porta 5432) ela é usada só aqui no build pra migrate + seed.
 */
import { execSync } from "node:child_process";

function run(cmd: string, env: NodeJS.ProcessEnv = process.env) {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { stdio: "inherit", env });
}

run("npx prisma generate");

if (process.env.DATABASE_URL) {
  const migrationUrl = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!process.env.DIRECT_URL) {
    console.warn("\n[vercel-build] DIRECT_URL não definido: usando DATABASE_URL também para as migrations.");
  }
  const migrationEnv = { ...process.env, DATABASE_URL: migrationUrl };
  run("npx prisma migrate deploy", migrationEnv);
  run("npx tsx prisma/seed.ts", migrationEnv);
} else {
  console.warn(
    "\n[vercel-build] DATABASE_URL não definido: tabelas NÃO foram criadas. O site vai falhar ao abrir até o banco ser configurado."
  );
}

// Só no Preview de homologação: testa a API de Orders com o token de teste, que não sai da Vercel.
// O script se recusa a rodar fora de homologação. O resultado fica no log do build.
if (process.env.MP_HOMOLOG_ON_BUILD === "true") {
  try {
    run("npx tsx scripts/homolog-mercadopago.ts");
  } catch {
    console.error("\n[vercel-build] HOMOLOGAÇÃO DO MERCADO PAGO FALHOU. Veja o erro acima; o build continua.");
  }
}

run("npx next build");
