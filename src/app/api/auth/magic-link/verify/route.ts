import { NextResponse } from "next/server";
import {
  consumeMagicLoginToken,
  createSessionRecord,
  setSessionCookie,
} from "@/lib/auth/session";
import { getEnv } from "@/lib/env";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token")?.trim() ?? "";
  const env = getEnv();

  if (!token) {
    return NextResponse.redirect(new URL("/entrar?erro=link-invalido", env.appBaseUrl));
  }

  const user = await consumeMagicLoginToken(token);
  if (!user) {
    return NextResponse.redirect(new URL("/entrar?erro=link-expirado", env.appBaseUrl));
  }

  const { jwt, expiresAt } = await createSessionRecord({
    userId: user.id,
    role: user.role,
    userAgent: request.headers.get("user-agent"),
  });
  await setSessionCookie(jwt, expiresAt);

  return NextResponse.redirect(new URL("/minha-conta", env.appBaseUrl));
}
