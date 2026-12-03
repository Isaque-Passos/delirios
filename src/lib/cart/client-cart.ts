export interface ProvisionalCartItem {
  variantId: string;
  quantity: number;
}

const STORAGE_KEY = "delirio_store_cart_v1";

export function readProvisionalCart(): ProvisionalCartItem[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (i): i is ProvisionalCartItem =>
        Boolean(i) &&
        typeof i.variantId === "string" &&
        typeof i.quantity === "number" &&
        i.quantity > 0
    );
  } catch {
    return [];
  }
}

export function writeProvisionalCart(items: ProvisionalCartItem[]) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
}

export function addToProvisionalCart(variantId: string, quantity: number) {
  const current = readProvisionalCart();
  const existing = current.find((i) => i.variantId === variantId);
  if (existing) {
    existing.quantity = Math.min(10, existing.quantity + quantity);
  } else {
    current.push({ variantId, quantity: Math.min(10, Math.max(1, quantity)) });
  }
  writeProvisionalCart(current);
}

export function clearProvisionalCart() {
  if (typeof window === "undefined") return;
  window.localStorage.removeItem(STORAGE_KEY);
}
