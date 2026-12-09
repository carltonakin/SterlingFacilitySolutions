import type { RequestHandler } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { env, integrations } from "../config/env.js";
import { HttpError } from "../lib/http-error.js";
import { authenticateLocalAdmin, isLocalAdminToken } from "../services/local-admin-auth.js";
import { authenticatePortalAdmin, isPortalAdminToken } from "../services/portal-admin-auth.js";

export type AppRole = "Client" | "Cleaner" | "Admin";

export interface AuthContext {
  userId: string;
  subject: string;
  email: string;
  roles: AppRole[];
}

let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
export type IdentityVerifier = (token: string) => Promise<JWTPayload>;

async function verifySupabaseToken(token: string) {
  if (!integrations.supabase || !env.SUPABASE_URL) {
    throw new HttpError(503, "Authentication is not configured.", "AUTH_UNAVAILABLE");
  }
  jwks ??= createRemoteJWKSet(new URL(`${env.SUPABASE_URL}/auth/v1/.well-known/jwks.json`));
  const { payload } = await jwtVerify(token, jwks, {
    issuer: `${env.SUPABASE_URL}/auth/v1`,
    audience: "authenticated",
    requiredClaims: ["sub", "exp", "email"],
    algorithms: ["ES256", "RS256", "EdDSA"]
  });
  return payload;
}

async function syncIdentity(subject: string, email: string): Promise<AuthContext> {
  const existing = await prisma.user.findUnique({ where: { supabaseSubject: subject } });
  if (existing && existing.status !== "Active") throw new HttpError(403, "Your account is not active.", "ACCOUNT_DISABLED");
  if (existing?.email === email) {
    const [profile, roles] = await Promise.all([
      prisma.userProfile.findUnique({ where: { userId: existing.id }, select: { id: true } }),
      prisma.roleAssignment.findMany({ where: { userId: existing.id }, select: { role: true } })
    ]);
    if (profile && roles.some(({ role }) => role === "Client")) return authContext(existing.id, subject, email, roles);
  }
  const user = await prisma.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<Array<{ result: number }>>`
      DECLARE @result int;
      EXEC @result = sp_getapplock @Resource = ${`Sterling:Identity:${subject.toLowerCase()}`}, @LockMode = 'Exclusive',
        @LockOwner = 'Transaction', @LockTimeout = 10000;
      SELECT @result AS result;
    `;
    if (!lock || lock.result < 0) throw new HttpError(503, "Account setup is busy. Try again.", "IDENTITY_BUSY");
    const identity = await tx.user.upsert({
      where: { supabaseSubject: subject },
      update: { email },
      create: { supabaseSubject: subject, email }
    });
    await tx.userProfile.upsert({
      where: { userId: identity.id },
      update: {},
      create: { userId: identity.id, timezone: env.BUSINESS_TIMEZONE }
    });
    await tx.roleAssignment.upsert({
      where: { userId_role: { userId: identity.id, role: "Client" } },
      update: {},
      create: { userId: identity.id, role: "Client" }
    });
    return identity;
  }, { maxWait: 20_000, timeout: 20_000 });
  if (user.status !== "Active") throw new HttpError(403, "Your account is not active.", "ACCOUNT_DISABLED");
  const roleRows = await prisma.roleAssignment.findMany({ where: { userId: user.id } });
  return authContext(user.id, subject, email, roleRows);
}

function authContext(userId: string, subject: string, email: string, roleRows: { role: string }[]): AuthContext {
  const roles = roleRows.map((row) => row.role).filter((role): role is AppRole => ["Client", "Cleaner", "Admin"].includes(role));
  return { userId, subject, email, roles };
}

export const authenticate: RequestHandler = async (request, response, next) => {
  let payload: JWTPayload;
  try {
    const authorization = request.header("authorization");
    if (!authorization?.startsWith("Bearer ")) {
      throw new HttpError(401, "A valid bearer token is required.", "UNAUTHENTICATED");
    }
    const token = authorization.slice(7);
    if (isLocalAdminToken(token)) {
      const identity = await authenticateLocalAdmin(request, token);
      if (!identity) throw new HttpError(401, "The local session has ended. Sign in again.", "INVALID_TOKEN");
      request.auth = identity;
      return next();
    }
    if (isPortalAdminToken(token)) {
      const identity = await authenticatePortalAdmin(token);
      if (!identity) throw new HttpError(401, "Your session has ended. Sign in again.", "INVALID_TOKEN");
      request.auth = identity;
      return next();
    }
    const verifier: IdentityVerifier = response.locals.identityVerifier ?? verifySupabaseToken;
    payload = await verifier(token);
  } catch (error) {
    if (error instanceof HttpError) return next(error);
    return next(new HttpError(401, "The access token is invalid or expired.", "INVALID_TOKEN"));
  }
  const identity = z.object({ sub: z.uuid(), email: z.email().max(320) }).safeParse(payload);
  if (!identity.success) return next(new HttpError(401, "Token identity claims are incomplete.", "INVALID_TOKEN"));
  request.auth = await syncIdentity(identity.data.sub, identity.data.email.toLowerCase());
  next();
};

export const requireRole = (...allowed: AppRole[]): RequestHandler => (request, _response, next) => {
  if (!request.auth) return next(new HttpError(401, "Authentication is required.", "UNAUTHENTICATED"));
  if (!request.auth.roles.some((role) => allowed.includes(role))) {
    return next(new HttpError(403, "You do not have permission to access this resource.", "FORBIDDEN"));
  }
  next();
};
