import {
  consumeMagicLoginToken,
  createSessionRecord,
  setSessionCookie,
} from "@/lib/auth/session";

/** Redireciona dentro do mesmo domínio em que a pessoa está, para o cookie de sessão valer. */
function seeOther(path: string) {
  return new Response(null, { status: 303, headers: { Location: path } });
}

/** Links antigos apontam para cá: leva à página de confirmação sem gastar o token. */
export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get("token")?.trim();
  if (!token) return seeOther("/entrar?erro=link-invalido");
  return seeOther(`/entrar/confirmar?token=${encodeURIComponent(token)}`);
}

export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const value = form?.get("token");
  const token = typeof value === "string" ? value.trim() : "";
  if (!token) return seeOther("/entrar?erro=link-invalido");

  const user = await consumeMagicLoginToken(token);
  if (!user) return seeOther("/entrar?erro=link-expirado");

  const { jwt, expiresAt } = await createSessionRecord({
    userId: user.id,
    role: user.role,
    userAgent: request.headers.get("user-agent"),
  });
  await setSessionCookie(jwt, expiresAt);

  return seeOther("/minha-conta");
}
