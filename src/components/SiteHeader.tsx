"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { SessionUser } from "@/lib/auth/session";
import styles from "./SiteHeader.module.css";

interface SiteHeaderProps {
  user: SessionUser | null;
}

export function SiteHeader({ user }: SiteHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && menuOpen) {
        setMenuOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  return (
    <header className={styles.header}>
      <Link href="/" className={styles.brand} aria-label="Atlética Delírio, página inicial">
        <img
          src="/assets/logo-delirios.png"
          alt="Escudo oficial da Atlética Delírio"
          width={68}
          height={68}
        />
        <div>
          <span className={styles.brandTitle}>ATLÉTICA DELÍRIO</span>
          <small className={styles.brandSub}>BIOMEDICINA · UNIARAXÁ</small>
        </div>
      </Link>

      <button
        type="button"
        className={styles.menuButton}
        aria-expanded={menuOpen}
        aria-controls="main-navigation"
        onClick={() => setMenuOpen((prev) => !prev)}
      >
        Menu <span aria-hidden="true">{menuOpen ? "✕" : "☰"}</span>
      </button>

      <nav
        id="main-navigation"
        aria-label="Menu principal"
        className={`${styles.nav} ${menuOpen ? styles.navOpen : ""}`}
        onClick={(e) => {
          if ((e.target as HTMLElement).tagName === "A") {
            setMenuOpen(false);
          }
        }}
      >
        <Link href="/sobre">A atlética</Link>
        <Link href="/eventos">Eventos</Link>
        <Link href="/loja">Loja</Link>
        <Link href="/carrinho">Carrinho</Link>
        <Link href="/suporte">Suporte</Link>
        {user?.role === "DOORKEEPER" && <Link href="/portaria">Portaria</Link>}
        {user?.role === "ADMIN" && (
          <>
            <Link href="/portaria">Portaria</Link>
            <Link href="/admin">Painel Admin</Link>
          </>
        )}
      </nav>

      <div className={styles.actions}>
        {user ? (
          <Link href="/minha-conta" className={styles.cta}>
            Minha conta <span className={styles.ctaArrow} aria-hidden="true">↗</span>
          </Link>
        ) : (
          <Link href="/entrar" className={styles.cta}>
            Entrar <span className={styles.ctaArrow} aria-hidden="true">↗</span>
          </Link>
        )}
      </div>
    </header>
  );
}
