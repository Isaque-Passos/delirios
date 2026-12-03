import crypto from "node:crypto";

export function generateReadableCode(prefix: string): string {
  const bytes = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `${prefix}-${bytes.slice(0, 4)}-${bytes.slice(4, 8)}`;
}
