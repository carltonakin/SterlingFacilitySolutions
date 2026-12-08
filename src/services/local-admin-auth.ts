import { randomBytes } from "node:crypto";
import type { Request } from "express";
import { env } from "../config/env.js";
import { localAdminEmail, localAdminSubject, verifyLocalAdminPassword } from "../config/local-admin.js";
import { prisma } from "../lib/prisma.js";
import type { AuthContext } from "../middleware/auth.js";

const tokenPrefix = "local-admin.";
const sessions = new Map<string, number>();
const sessionLifetime = 8 * 60 * 60 * 1000;

export const isLocalAdminToken = (token: string) => token.startsWith(tokenPrefix);

export function localAdminRequest(request: Request) {
  return Boolean(env.LOCAL_ADMIN_PASSWORD_HASH &&
    ["127.0.0.1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "") &&
    request.header("host") === new URL(env.APP_BASE_URL).host &&
    (!request.header("origin") || request.header("origin") === env.APP_BASE_URL));
}

export async function seededLocalAdmin(): Promise<AuthContext | undefined> {
  const user = await prisma.user.findUnique({ where: { supabaseSubject: localAdminSubject } });
  if (user?.status !== "Active" || user.email !== localAdminEmail) return;
  const grant = await prisma.roleAssignment.findUnique({ where: { userId_role: { userId: user.id, role: "Admin" } } });
  if (grant) return { userId: user.id, subject: user.supabaseSubject, email: user.email, roles: ["Admin"] };
}

export async function startLocalAdminSession(request: Request, username: string, password: string) {
  const hash = env.LOCAL_ADMIN_PASSWORD_HASH;
  if (!hash || !localAdminRequest(request) || username.toLowerCase() !== localAdminEmail ||
      !await verifyLocalAdminPassword(password, hash) || !await seededLocalAdmin()) return;

  const now = Date.now();
  for (const [token, expires] of sessions) {
    if (expires <= now) sessions.delete(token);
  }
  if (sessions.size >= 32) sessions.delete(sessions.keys().next().value!);
  const token = tokenPrefix + randomBytes(32).toString("base64url");
  sessions.set(token, now + sessionLifetime);
  return token;
}

export async function authenticateLocalAdmin(request: Request, token: string) {
  if (!localAdminRequest(request)) return;
  const expires = sessions.get(token);
  if (!expires) return;
  if (expires <= Date.now()) {
    sessions.delete(token);
    return;
  }
  const identity = await seededLocalAdmin();
  if (!identity) sessions.delete(token);
  return identity;
}

export function endLocalAdminSession(request: Request, token: string) {
  if (localAdminRequest(request)) sessions.delete(token);
}
