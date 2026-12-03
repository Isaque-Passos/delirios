export const TIMEZONE_SAO_PAULO = "America/Sao_Paulo";

/** Formata valor inteiro em centavos para moeda brasileira (ex.: R$ 35,00). */
export function formatCentsBRL(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "A definir";
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
  }).format(cents / 100);
}

/** Formata data/hora sempre no fuso oficial America/Sao_Paulo. */
export function formatDateTimeBR(input: Date | string | null | undefined): string {
  if (!input) return "A confirmar";
  const date = typeof input === "string" ? new Date(input) : input;
  if (Number.isNaN(date.getTime())) return "Data inválida";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: TIMEZONE_SAO_PAULO,
    dateStyle: "short",
    timeStyle: "short",
  }).format(date);
}

/** Formata apenas data em America/Sao_Paulo. */
export function formatDateBR(input: Date | string | null | undefined): string {
  if (!input) return "A confirmar";
  const date = typeof input === "string" ? new Date(input) : input;
  if (Number.isNaN(date.getTime())) return "Data inválida";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: TIMEZONE_SAO_PAULO,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

/** Formata apenas horário em America/Sao_Paulo. */
export function formatTimeBR(input: Date | string | null | undefined): string {
  if (!input) return "A confirmar";
  const date = typeof input === "string" ? new Date(input) : input;
  if (Number.isNaN(date.getTime())) return "Horário inválido";
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: TIMEZONE_SAO_PAULO,
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

/** Normaliza texto removendo acentos e espaços excedentes para comparação segura. */
export function normalizeText(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

/** Valida se o endereço informado pertence exclusivamente à área atendida (Araxá/MG). */
export function isAraxaDeliveryAddress(city: string, state: string): boolean {
  const normalizedCity = normalizeText(city);
  const normalizedState = normalizeText(state);
  const validCity = normalizedCity === "araxa";
  const validState = normalizedState === "mg" || normalizedState === "minas gerais";
  return validCity && validState;
}
