import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { SignJWT, jwtVerify } from "jose";
import { cookies, headers } from "next/headers";
import { UserRole } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { getEnv } from "@/lib/env";
import { hashClientIdentifier, recordAuditLog } from "@/lib/audit/audit";

export const SESSION_COOKIE_NAME = "delirio_session";
export const ORDER_ACCESS_COOKIE_NAME = "delirio_order_cap";
const SESSION_DURATION_MS = 1000 * 60 * 60 * 24 * 7; // 7 dias
const MAGIC_LINK_TTL_MS = 1000 * 60 * 15; // 15 minutos

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  role: UserRole;
  sessionId: string;
}

function getJwtSecretKey(): Uint8Array {
  return new TextEncoder().encode(getEnv().authSecret);
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function hashOpaqueToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function generateOpaqueToken(bytes = 24): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

async function signSessionJwt(sessionId: string, userId: string, role: UserRole, expiresAt: Date) {
  return new SignJWT({ sid: sessionId, uid: userId, role })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
    .sign(getJwtSecretKey());
}

async function verifySessionJwt(token: string): Promise<{ sid: string; uid: string } | null> {
  try {
    const { payload } = await jwtVerify(token, getJwtSecretKey(), {
      algorithms: ["HS256"],
    });
    if (typeof payload.sid !== "string" || typeof payload.uid !== "string") {
      return null;
    }
    return { sid: payload.sid, uid: payload.uid };
  } catch {
    return null;
  }
}

export async function createSessionRecord(params: {
  userId: string;
  role: UserRole;
  userAgent?: string | null;
  ipAddress?: string | null;
}) {
  const rawToken = generateOpaqueToken(32);
  const tokenHash = hashOpaqueToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_DURATION_MS);

  const session = await prisma.session.create({
    data: {
      tokenHash,
      userId: params.userId,
      expiresAt,
      userAgent: params.userAgent?.slice(0, 250) ?? null,
      ipHash: params.ipAddress ? hashClientIdentifier(params.ipAddress) : null,
    },
  });

  const jwt = await signSessionJwt(session.id, params.userId, params.role, expiresAt);
  return { session, jwt, expiresAt };
}

export async function resolveUserFromJwt(jwt: string | undefined | null): Promise<SessionUser | null> {
  if (!jwt) return null;
  const decoded = await verifySessionJwt(jwt);
  if (!decoded) return null;

  const session = await prisma.session.findUnique({
    where: { id: decoded.sid },
    include: { user: true },
  });

  if (
    !session ||
    session.revokedAt !== null ||
    session.expiresAt <= new Date() ||
    !session.user.active ||
    session.userId !== decoded.uid
  ) {
    return null;
  }

  return {
    id: session.user.id,
    name: session.user.name,
    email: session.user.email,
    phone: session.user.phone,
    role: session.user.role,
    sessionId: session.id,
  };
}

export async function getCurrentSessionUser(): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  return resolveUserFromJwt(token);
}

export async function setSessionCookie(jwt: string, expiresAt: Date): Promise<void> {
  const cookieStore = await cookies();
  const env = getEnv();
  cookieStore.set(SESSION_COOKIE_NAME, jwt, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProduction,
    path: "/",
    expires: expiresAt,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
}

export async function revokeCurrentSession(): Promise<void> {
  const user = await getCurrentSessionUser();
  if (user) {
    await prisma.session.updateMany({
      where: { id: user.sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
  await clearSessionCookie();
}

export async function getRequestClientKey(request?: Request): Promise<string> {
  let forwarded: string | undefined;
  let realIp: string | undefined;

  if (request) {
    forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
    realIp = request.headers.get("x-real-ip")?.trim();
  } else {
    try {
      const hdrs = await headers();
      forwarded = hdrs.get("x-forwarded-for")?.split(",")[0]?.trim();
      realIp = hdrs.get("x-real-ip")?.trim();
    } catch {
      // Chamada direta fora de escopo HTTP Next.js (ex.: testes Vitest)
    }
  }

  return hashClientIdentifier(forwarded || realIp || "local-client");
}

export async function requireSessionUser(): Promise<SessionUser> {
  const user = await getCurrentSessionUser();
  if (!user) {
    throw new AuthError("Autenticação obrigatória.", 401);
  }
  return user;
}

export async function requireRole(allowedRoles: UserRole[]): Promise<SessionUser> {
  const user = await requireSessionUser();
  if (!allowedRoles.includes(user.role)) {
    throw new AuthError("Permissão insuficiente para esta operação.", 403);
  }
  return user;
}

export class AuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Cria token de acesso por e-mail expirável e de uso único (magic link). */
export async function createMagicLoginToken(rawEmail: string) {
  const email = normalizeEmail(rawEmail);
  const existingUser = await prisma.user.findUnique({ where: { email } });
  const rawToken = generateOpaqueToken(32);
  const tokenHash = hashOpaqueToken(rawToken);
  const expiresAt = new Date(Date.now() + MAGIC_LINK_TTL_MS);

  await prisma.authToken.create({
    data: {
      email,
      userId: existingUser?.id ?? null,
      tokenHash,
      purpose: "MAGIC_LOGIN",
      expiresAt,
    },
  });

  return { email, rawToken, expiresAt, userExists: Boolean(existingUser) };
}

/** Consome token de magic link de forma atômica, impedindo reutilização. */
export async function consumeMagicLoginToken(rawToken: string) {
  const tokenHash = hashOpaqueToken(rawToken);
  const now = new Date();

  const result = await prisma.$transaction(async (tx) => {
    const token = await tx.authToken.findUnique({ where: { tokenHash } });
    if (!token || token.usedAt !== null || token.expiresAt <= now || token.purpose !== "MAGIC_LOGIN") {
      return null;
    }

    const updated = await tx.authToken.updateMany({
      where: { id: token.id, usedAt: null },
      data: { usedAt: now },
    });
    if (updated.count === 0) return null;

    let user = token.userId
      ? await tx.user.findUnique({ where: { id: token.userId } })
      : await tx.user.findUnique({ where: { email: token.email } });

    if (!user) {
      user = await tx.user.create({
        data: {
          email: token.email,
          name: token.email.split("@")[0] || "Comprador",
          role: "BUYER",
        },
      });
    }

    if (!user.active) return null;
    return user;
  });

  if (!result) return null;

  await recordAuditLog({
    actorUserId: result.id,
    actorRole: result.role,
    action: "AUTH_MAGIC_LOGIN",
    entityType: "User",
    entityId: result.id,
    summary: "Login realizado via link temporário de acesso",
  });

  return result;
}

/**
 * Cookie de capacidade escopada para que um visitante recém-saído do checkout
 * acompanhe apenas o próprio pedido gerado nesta sessão, sem acesso a outros pedidos.
 */
export async function signOrderCapabilityCookie(entries: Array<{ orderId: string; rawToken: string }>) {
  const capped = entries.slice(-10);
  const expiresAt = new Date(Date.now() + 1000 * 60 * 60 * 24);
  return {
    jwt: await new SignJWT({ orders: capped })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
      .sign(getJwtSecretKey()),
    expiresAt,
  };
}

export async function readOrderCapabilities(): Promise<Array<{ orderId: string; rawToken: string }>> {
  const cookieStore = await cookies();
  const value = cookieStore.get(ORDER_ACCESS_COOKIE_NAME)?.value;
  if (!value) return [];
  try {
    const { payload } = await jwtVerify(value, getJwtSecretKey(), {
      algorithms: ["HS256"],
    });
    if (!Array.isArray(payload.orders)) return [];
    return payload.orders.filter(
      (item): item is { orderId: string; rawToken: string } =>
        Boolean(item) && typeof item.orderId === "string" && typeof item.rawToken === "string"
    );
  } catch {
    return [];
  }
}

export async function grantOrderCapabilityCookie(orderId: string, rawToken: string): Promise<void> {
  const existing = await readOrderCapabilities();
  const filtered = existing.filter((entry) => entry.orderId !== orderId);
  filtered.push({ orderId, rawToken });
  const { jwt, expiresAt } = await signOrderCapabilityCookie(filtered);
  const cookieStore = await cookies();
  cookieStore.set(ORDER_ACCESS_COOKIE_NAME, jwt, {
    httpOnly: true,
    sameSite: "lax",
    secure: getEnv().isProduction,
    path: "/",
    expires: expiresAt,
  });
}

export function verifyOrderTokenMatchesHash(rawToken: string, expectedHash: string): boolean {
  const candidate = Buffer.from(hashOpaqueToken(rawToken), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}
