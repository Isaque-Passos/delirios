import type { Metadata } from "next";
import { Barlow_Condensed, DM_Sans } from "next/font/google";
import "./globals.css";
import { getCurrentSessionUser } from "@/lib/auth/session";
import { getOperationalGuards } from "@/lib/settings/settings";
import { SiteHeader } from "@/components/SiteHeader";
import { SiteFooter } from "@/components/SiteFooter";
import { CookieConsent } from "@/components/CookieConsent";

const barlowCondensed = Barlow_Condensed({
  subsets: ["latin"],
  weight: ["500", "600", "700", "800", "900"],
  variable: "--font-display",
  display: "swap",
});

const dmSans = DM_Sans({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-body",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Atlética Delírio — Biomedicina · UNIARAXÁ",
  description:
    "Plataforma oficial da Atlética Delírio, curso de Biomedicina do UNIARAXÁ em Araxá/MG. Festas, encontros, ingressos e loja oficial.",
  icons: {
    icon: "/assets/logo-delirios.png",
  },
};

export const dynamic = "force-dynamic";

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [user, guards] = await Promise.all([
    getCurrentSessionUser().catch(() => null),
    getOperationalGuards().catch(() => null),
  ]);

  const isHomologation = guards ? guards.isHomologation : true;

  return (
    <html lang="pt-BR" className={`${barlowCondensed.variable} ${dmSans.variable}`}>
      <body>
        <a className="skip" href="#conteudo">
          Pular para o conteúdo
        </a>
        {isHomologation && (
          <div
            role="status"
            style={{
              background: "#420d20",
              borderBottom: "1px solid rgba(219, 183, 103, 0.38)",
              color: "#f2eee5",
              fontSize: "12px",
              padding: "8px 5.2%",
              display: "flex",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: "8px",
            }}
          >
            <span>
              <strong style={{ color: "#dbb767" }}>MODO HOMOLOGAÇÃO:</strong>{" "}
              conta recebedora definitiva e regras comerciais em aprovação. Nenhuma cobrança real está ativa.
            </span>
            <span style={{ color: "#dbb767" }}>Atlética Delírio · UNIARAXÁ</span>
          </div>
        )}
        <SiteHeader user={user} />
        <main id="conteudo">{children}</main>
        <SiteFooter instagramHandle={guards?.settings.instagramHandle ?? "@atleticadelirio_"} />
        <CookieConsent />
      </body>
    </html>
  );
}
