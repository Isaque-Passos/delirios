"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import styles from "./CookieConsent.module.css";
import {
  OPEN_PREFERENCES_EVENT,
  openCookiePreferences,
  readCookieConsent,
  saveCookieConsent,
} from "@/lib/privacy/cookie-consent-client";

/**
 * Banner e painel de preferências de cookies (LGPD).
 * Hoje o site só usa cookies necessários; as categorias opcionais ficam
 * desligadas por padrão e só devem ser usadas via hasCookieConsent().
 */
export function CookieConsent() {
  const [showBanner, setShowBanner] = useState(false);
  const [showDialog, setShowDialog] = useState(false);
  const [analytics, setAnalytics] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!readCookieConsent()) setShowBanner(true);

    function onOpen() {
      const current = readCookieConsent();
      setAnalytics(current?.analytics ?? false);
      setMarketing(current?.marketing ?? false);
      setShowDialog(true);
    }
    window.addEventListener(OPEN_PREFERENCES_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_PREFERENCES_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (!showDialog) return;
    dialogRef.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setShowDialog(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showDialog]);

  const decide = useCallback((choice: { analytics: boolean; marketing: boolean }) => {
    saveCookieConsent(choice);
    setShowBanner(false);
    setShowDialog(false);
  }, []);

  return (
    <>
      {showBanner && !showDialog && (
        <section className={styles.banner} role="region" aria-label="Aviso de cookies">
          <h2 className={styles.title}>Sua privacidade importa</h2>
          <p className={styles.text}>
            Usamos cookies necessários para o site funcionar (login, carrinho e acompanhamento de pedidos). Cookies
            opcionais, como os de análise de acesso, só são usados se você permitir. Saiba mais na nossa{" "}
            <Link href="/privacidade#cookies">Política de Privacidade</Link>.
          </p>
          <div className={styles.actions}>
            <button type="button" className="btn btn-gold" onClick={() => decide({ analytics: true, marketing: true })}>
              Aceitar todos
            </button>
            <button type="button" className="btn btn-outline" onClick={() => decide({ analytics: false, marketing: false })}>
              Só os necessários
            </button>
            <button type="button" className="btn btn-outline" onClick={openCookiePreferences}>
              Personalizar
            </button>
          </div>
        </section>
      )}

      {showDialog && (
        <div className={styles.overlay} onClick={() => setShowDialog(false)}>
          <div
            ref={dialogRef}
            className={styles.dialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="cookie-pref-title"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="cookie-pref-title" className={styles.title}>
              Preferências de cookies
            </h2>
            <p className={styles.text}>
              Escolha quais cookies opcionais você permite. Você pode mudar de ideia quando quiser pelo link
              &quot;Preferências de cookies&quot; no rodapé.
            </p>

            <div className={styles.category}>
              <h3>Necessários</h3>
              <span className={styles.switch}>Sempre ativos</span>
              <p>Login, carrinho, acompanhamento de pedidos e segurança. Sem eles o site não funciona.</p>
            </div>

            <div className={styles.category}>
              <h3>Análise e desempenho</h3>
              <label className={styles.switch}>
                <input type="checkbox" checked={analytics} onChange={(e) => setAnalytics(e.target.checked)} />
                {analytics ? "Permitido" : "Bloqueado"}
              </label>
              <p>Medem visitas de forma agregada para melhorarmos o site. No momento não usamos nenhum.</p>
            </div>

            <div className={styles.category}>
              <h3>Marketing</h3>
              <label className={styles.switch}>
                <input type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} />
                {marketing ? "Permitido" : "Bloqueado"}
              </label>
              <p>Ajudam a mostrar anúncios dos nossos eventos em redes sociais. No momento não usamos nenhum.</p>
            </div>

            <div className={styles.actions}>
              <button type="button" className="btn btn-gold" onClick={() => decide({ analytics, marketing })}>
                Salvar escolhas
              </button>
              <button type="button" className="btn btn-outline" onClick={() => decide({ analytics: false, marketing: false })}>
                Recusar opcionais
              </button>
              <button type="button" className="btn btn-outline" onClick={() => decide({ analytics: true, marketing: true })}>
                Aceitar todos
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function CookiePreferencesLink() {
  return (
    <button type="button" className={styles.footerLink} onClick={openCookiePreferences}>
      Preferências de cookies
    </button>
  );
}
