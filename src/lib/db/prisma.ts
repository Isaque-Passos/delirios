import { PrismaClient, Prisma } from "@prisma/client";
import { runtimeDatabaseUrl } from "./runtime-url";

const globalForPrisma = globalThis as unknown as {
  __delirioPrisma?: PrismaClient;
};

export const prisma =
  globalForPrisma.__delirioPrisma ??
  new PrismaClient({
    datasourceUrl: runtimeDatabaseUrl(
      process.env.DATABASE_URL,
      process.env.SUPABASE_TRANSACTION_POOLER === "true"
    ),
    log: process.env.NODE_ENV === "development" ? ["error", "warn"] : ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.__delirioPrisma = prisma;
}

export type DbTx = Prisma.TransactionClient;

export async function lockUserRow(tx: DbTx, userId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
}

/** Bloqueia uma linha para atualização exclusiva dentro da transação PostgreSQL. */
export async function lockOrderRow(tx: DbTx, orderId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Order" WHERE id = ${orderId} FOR UPDATE`;
}

export async function lockEventRow(tx: DbTx, eventId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Event" WHERE id = ${eventId} FOR UPDATE`;
}

export async function lockTicketLotRows(tx: DbTx, lotIds: string[]): Promise<void> {
  const sorted = [...new Set(lotIds)].sort();
  for (const lotId of sorted) {
    await tx.$queryRaw`SELECT id FROM "TicketLot" WHERE id = ${lotId} FOR UPDATE`;
  }
}

export async function lockProductVariantRows(tx: DbTx, variantIds: string[]): Promise<void> {
  const sorted = [...new Set(variantIds)].sort();
  for (const variantId of sorted) {
    await tx.$queryRaw`SELECT id FROM "ProductVariant" WHERE id = ${variantId} FOR UPDATE`;
  }
}

export async function lockTicketRow(tx: DbTx, ticketId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Ticket" WHERE id = ${ticketId} FOR UPDATE`;
}
