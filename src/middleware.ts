import { NextResponse, type NextRequest } from "next/server";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** Rotas chamadas por outros servidores (sem navegador), que não mandam Origin do site. */
const CROSS_SITE_ALLOWED_PREFIXES = ["/api/payments/webhook/"];

/**
 * Proteção extra contra CSRF: rejeita requisições que alteram dados (POST, PATCH,
 * DELETE...) vindas de outro site. O cookie de sessão já é SameSite=Lax, isto é
 * uma segunda barreira caso algum navegador ou configuração falhe.
 */
export function middleware(request: NextRequest) {
  if (SAFE_METHODS.has(request.method)) return NextResponse.next();
  const { pathname } = request.nextUrl;
  if (CROSS_SITE_ALLOWED_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return NextResponse.next();
  }

  if (request.headers.get("sec-fetch-site") === "cross-site") {
    return forbidden();
  }

  const origin = request.headers.get("origin");
  if (origin) {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = null;
    }
    if (!host || originHost !== host) {
      return forbidden();
    }
  }

  return NextResponse.next();
}

function forbidden() {
  return NextResponse.json({ error: "Requisição de origem não permitida." }, { status: 403 });
}

export const config = {
  matcher: "/api/:path*",
};
