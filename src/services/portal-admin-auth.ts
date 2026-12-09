import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import type { AuthContext } from "../middleware/auth.js";

const subjectPrefix = "portal-admin:";
const tokenPrefix = "portal-admin.";
const tokenFormat = /^portal-admin\.[A-Za-z0-9_-]{43}$/;
const passwordFormat = /^scrypt-v1\.([a-f0-9]{32})\.([a-f0-9]{64})$/;
const scryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 40 * 1024 * 1024 };

type PortalAdmin = Omit<AuthContext, "roles">;

const activePortalAdmins = Prisma.sql`
  FROM dbo.portal_admin_credentials AS c
  JOIN dbo.users AS u ON u.id = c.user_id
  JOIN dbo.role_assignments AS r ON r.user_id = u.id AND r.role = 'Admin'`;
const activePortalAdmin = Prisma.sql`u.status = 'Active' AND u.supabase_subject LIKE ${`${subjectPrefix}%`}`;

export const isPortalAdminSubject = (subject: string) => subject.startsWith(subjectPrefix);
export const isPortalAdminToken = (token: string) => token.startsWith(tokenPrefix);
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

function deriveKey(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, scryptOptions, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPortalAdminPassword(password: string) {
  const salt = randomBytes(16);
  const key = await deriveKey(password, salt);
  return `scrypt-v1.${salt.toString("hex")}.${key.toString("hex")}`;
}

export async function portalAdminCredential(email: string) {
  const [credential] = await prisma.$queryRaw<Array<{ userId: string; passwordHash: string }>>`
    SELECT c.user_id AS userId, c.password_hash AS passwordHash
    ${activePortalAdmins}
    WHERE ${activePortalAdmin} AND u.email = ${email}`;
  return credential;
}

export async function portalAdminAvailable() {
  const [row] = await prisma.$queryRaw<Array<{ available: number }>>`
    SELECT TOP 1 1 AS available ${activePortalAdmins} WHERE ${activePortalAdmin}`;
  return Boolean(row);
}

export async function startPortalAdminSession(credential: { userId: string; passwordHash: string }, password: string) {
  const [, salt, expected] = passwordFormat.exec(credential.passwordHash) ?? [];
  if (!salt || !expected) return;
  const key = await deriveKey(password, Buffer.from(salt, "hex"));
  if (!timingSafeEqual(key, Buffer.from(expected, "hex"))) return;

  const token = tokenPrefix + randomBytes(32).toString("base64url");
  const result = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`DELETE FROM dbo.portal_admin_sessions WHERE expires_at <= SYSUTCDATETIME()`;
    return tx.$executeRaw`
      INSERT INTO dbo.portal_admin_sessions (token_hash, user_id, expires_at)
      SELECT ${tokenHash(token)}, c.user_id, DATEADD(hour, 8, SYSUTCDATETIME())
      ${activePortalAdmins}
      WHERE ${activePortalAdmin} AND c.user_id = ${credential.userId} AND c.password_hash = ${credential.passwordHash}`;
  });
  if (result === 1) return token;
}

export async function authenticatePortalAdmin(token: string): Promise<AuthContext | undefined> {
  if (!tokenFormat.test(token)) return;
  const [identity] = await prisma.$queryRaw<PortalAdmin[]>`
    SELECT u.id AS userId, u.supabase_subject AS subject, u.email
    ${activePortalAdmins}
    JOIN dbo.portal_admin_sessions AS s ON s.user_id = u.id
    WHERE ${activePortalAdmin} AND s.token_hash = ${tokenHash(token)} AND s.expires_at > SYSUTCDATETIME()`;
  if (identity) return { ...identity, roles: ["Admin"] };
}

export async function endPortalAdminSession(token: string) {
  if (tokenFormat.test(token)) {
    await prisma.$executeRaw`DELETE FROM dbo.portal_admin_sessions WHERE token_hash = ${tokenHash(token)}`;
  }
}
