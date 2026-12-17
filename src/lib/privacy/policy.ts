/**
 * Constantes da Política de Privacidade (LGPD — Lei 13.709/2018).
 * Ao mudar o texto de /privacidade de forma relevante, atualize a versão e a data:
 * novos cadastros passam a registrar a versão nova.
 */
export const PRIVACY_POLICY_VERSION = "2026-12-15";
export const PRIVACY_POLICY_UPDATED_LABEL = "15 de dezembro de 2026";

/** Cookie que guarda a escolha do visitante sobre cookies opcionais. */
export const COOKIE_CONSENT_NAME = "delirio_cookie_consent";
/** Validade da escolha: 6 meses, depois o banner aparece de novo. */
export const COOKIE_CONSENT_MAX_AGE_SECONDS = 60 * 60 * 24 * 180;
/** Versão das categorias de cookies; mudar força o banner a reaparecer. */
export const COOKIE_CONSENT_VERSION = 1;

export type OptionalCookieCategory = "analytics" | "marketing";

export interface CookieConsent {
  v: number;
  /** Necessários: sempre ativos, não dependem de consentimento (art. 7º, V e IX). */
  necessary: true;
  analytics: boolean;
  marketing: boolean;
  /** ISO 8601 da escolha */
  at: string;
}

/** Inventário do que o site grava no navegador. Mantenha em dia ao adicionar algo. */
export const COOKIE_INVENTORY: Array<{
  name: string;
  category: "Necessário" | "Análise" | "Marketing";
  purpose: string;
  duration: string;
}> = [
  {
    name: "delirio_session",
    category: "Necessário",
    purpose: "Mantém você conectado à sua conta com segurança.",
    duration: "7 dias ou até sair",
  },
  {
    name: "delirio_order_cap",
    category: "Necessário",
    purpose: "Permite acompanhar o pedido que você acabou de fazer, mesmo sem conta.",
    duration: "24 horas",
  },
  {
    name: COOKIE_CONSENT_NAME,
    category: "Necessário",
    purpose: "Guarda sua escolha sobre cookies para não perguntar de novo.",
    duration: "6 meses",
  },
  {
    name: "delirio_store_cart_v1 (armazenamento local)",
    category: "Necessário",
    purpose: "Guarda os itens do seu carrinho neste navegador.",
    duration: "Até você finalizar ou limpar o carrinho",
  },
];
