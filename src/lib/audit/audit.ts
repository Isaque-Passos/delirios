import crypto from "node:crypto";
import { UserRole } from "@prisma/client";
import { prisma, type DbTx } from "@/lib/db/prisma";

export interface AuditInput {
  actorUserId?: string | null;
  actorRole?: UserRole | null;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  metadata?: Record<string, unknown>;
}

/** Grava registro de auditoria sem expor dados pessoais sensíveis. */
export async function recordAuditLog(input: AuditInput, db: DbTx | typeof prisma = prisma) {
  return db.auditLog.create({
    data: {
      actorUserId: input.actorUserId ?? null,
      actorRole: input.actorRole ?? null,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      summary: input.summary,
      metadataJson: input.metadata ? (input.metadata as object) : undefined,
    },
  });
}

export function hashClientIdentifier(raw: string): string {
  return crypto.createHash("sha256").update(raw).digest("hex").slice(0, 24);
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: Date;
}

/**
 * Rate limiting persistido em PostgreSQL para proteger login, checkout,
 * envio de suporte e validação de portaria contra tentativas abusivas.
 */
export async function checkRateLimit(
  bucketKey: string,
  maxRequests: number,
  windowMs: number
): Promise<RateLimitResult> {
  const now = new Date();
  const nextReset = new Date(now.getTime() + windowMs);

  return prisma.$transaction(async (tx) => {
    const existing = await tx.rateLimitRecord.findUnique({
      where: { key: bucketKey },
    });

    if (!existing || existing.resetAt <= now) {
      const updated = await tx.rateLimitRecord.upsert({
        where: { key: bucketKey },
        create: {
          key: bucketKey,
          count: 1,
          resetAt: nextReset,
        },
        update: {
          count: 1,
          resetAt: nextReset,
        },
      });
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - 1),
        resetAt: updated.resetAt,
      };
    }

    if (existing.count >= maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        resetAt: existing.resetAt,
      };
    }

    const updated = await tx.rateLimitRecord.update({
      where: { key: bucketKey },
      data: { count: { increment: 1 } },
    });

    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - updated.count),
      resetAt: updated.resetAt,
    };
  });
}
