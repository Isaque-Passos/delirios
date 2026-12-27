import type { Metadata } from "next";
import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Confirmar acesso",
  robots: { index: false },
  // "no-referrer" faria o navegador mandar "Origin: null" no POST, e a proteção de origem barraria o login.
  referrer: "same-origin",
};

/**
 * Destino do link enviado por e-mail. Abrir a página não gasta o link: antivírus e
 * provedores de e-mail abrem links sozinhos, então só o clique no botão (POST) faz o login.
 */
export default async function ConfirmarAcessoPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  if (typeof token !== "string" || !token.trim()) redirect("/entrar?erro=link-invalido");

  return (
    <section className="surface-black" style={{ padding: "64px 0", minHeight: "70vh" }}>
      <div className="container" style={{ maxWidth: "560px" }}>
        <p className="eyebrow eyebrow-gold">ACESSO SEGURO</p>
        <h1 style={{ fontSize: "clamp(40px, 5vw, 56px)", marginBottom: "18px" }}>Confirmar acesso</h1>
        <p style={{ marginBottom: "24px" }}>Clique no botão para entrar na sua conta.</p>
        <form method="post" action="/api/auth/magic-link/verify">
          <input type="hidden" name="token" value={token} />
          <button type="submit" className="btn btn-gold">
            Entrar na minha conta
          </button>
        </form>
      </div>
    </section>
  );
}
