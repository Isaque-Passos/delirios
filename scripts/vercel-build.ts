/**
 * Build usado pela Vercel (script "vercel-build" do package.json).
 * Com DATABASE_URL definido, cria/atualiza as tabelas (prisma migrate deploy) e
 * grava os dados base (seed) antes do `next build`. Assim o banco fica pronto só
 * com as variáveis de ambiente, sem rodar comandos no computador.
 * O seed só cria o administrador se SEED_ADMIN_EMAIL e SEED_ADMIN_PASSWORD existirem.
 */
import { execSync } from "node:child_process";

function run(cmd: string) {
  console.log(`\n> ${cmd}`);
  execSync(cmd, { stdio: "inherit" });
}

run("npx prisma generate");

if (process.env.DATABASE_URL) {
  run("npx prisma migrate deploy");
  run("npx tsx prisma/seed.ts");
} else {
  console.warn(
    "\n[vercel-build] DATABASE_URL não definido: tabelas NÃO foram criadas. O site vai falhar ao abrir até o banco ser configurado."
  );
}

run("npx next build");
