import Link from "next/link";
import styles from "./SiteFooter.module.css";
import { CookiePreferencesLink } from "./CookieConsent";

interface SiteFooterProps {
  instagramHandle: string;
}

export function SiteFooter({ instagramHandle }: SiteFooterProps) {
  const igClean = instagramHandle.replace(/^@/, "");
  return (
    <footer className={styles.footer}>
      <div className={styles.top}>
        <Link href="/" className={styles.brand}>
          ATLÉTICA DELÍRIO
          <span>BIOMEDICINA · UNIARAXÁ · ARAXÁ/MG</span>
        </Link>

        <nav aria-label="Links institucionais e políticas" className={styles.links}>
          <Link href="/sobre">Sobre a atlética</Link>
          <Link href="/eventos">Eventos</Link>
          <Link href="/loja">Loja</Link>
          <Link href="/suporte">Contato e suporte</Link>
          <Link href="/politicas">Entregas e cancelamento</Link>
          <Link href="/privacidade">Política de privacidade (LGPD)</Link>
          <CookiePreferencesLink />
          <Link href="/minha-conta">Área do comprador</Link>
        </nav>

        <div className={styles.meta}>
          <p>Araxá, Minas Gerais</p>
          <p>
            Instagram oficial:{" "}
            <a
              href={`https://instagram.com/${igClean}`}
              target="_blank"
              rel="noreferrer"
              style={{ color: "var(--gold)" }}
            >
              {instagramHandle}
            </a>
          </p>
        </div>
      </div>

      <div className={styles.bottom}>
        <span>CIÊNCIA, INTEGRAÇÃO E NOITES INESQUECÍVEIS.</span>
        <span>ATLÉTICA DELÍRIO — BIOMEDICINA UNIARAXÁ</span>
      </div>
    </footer>
  );
}
