import crypto from "node:crypto";

export function generateReadableCode(prefix: string): string {
  const bytes = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `${prefix}-${bytes.slice(0, 4)}-${bytes.slice(4, 8)}`;
}

/**
 * Gera um código legível que ainda não está em uso. Os códigos têm só 32 bits aleatórios;
 * sem esta checagem uma colisão violava a restrição UNIQUE e derrubava a transação inteira
 * (por exemplo, a que confirma um pagamento aprovado e emite os ingressos).
 */
export async function generateUniqueReadableCode(
  prefix: string,
  isTaken: (code: string) => Promise<boolean>,
  maxAttempts = 8
): Promise<string> {
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const code = generateReadableCode(prefix);
    if (!(await isTaken(code))) return code;
  }
  throw new Error(`Não foi possível gerar um código único com prefixo ${prefix}.`);
}
