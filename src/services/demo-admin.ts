import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { User } from "@supabase/supabase-js";
import { z } from "zod";
import { env } from "../config/env.js";
import { auditData } from "../lib/audit.js";
import { prisma } from "../lib/prisma.js";
import { privateSupabase } from "./supabase-service.js";

export class DemoSetupError extends Error {}

const ownershipKey = "sterling_demo_owner";
const removedUserStatus = "DemoRemoved";
const modeInput = z.enum(["development", "test", "isolated-demo"]);
const actionInput = z.enum(["seed", "cleanup"]);
type Mode = z.infer<typeof modeInput>;
export type DemoConfig = {
  email: string; mode: Mode; database: string; server: string; origin: string; password?: string;
};
type Target = { mode: string; origin: string; database?: string; server?: string };
type Identity = Pick<User, "id" | "email" | "app_metadata" | "email_confirmed_at">;

const reject = (message: string): never => { throw new DemoSetupError(message); };

export function demoConfig(source: NodeJS.ProcessEnv, action: "seed" | "cleanup", activeSupabaseUrl: string | undefined): DemoConfig {
  if (source.SEED_DEMO_ADMIN !== "true") reject("The demo admin command is disabled. Set SEED_DEMO_ADMIN=true for the isolated environment.");
  if (source.NODE_ENV !== "development" && source.NODE_ENV !== "test") reject("Use an explicit development or test NODE_ENV. Production is ineligible.");
  const parsedMode = modeInput.safeParse(source.DEMO_ADMIN_TARGET);
  if (!parsedMode.success) return reject("Set DEMO_ADMIN_TARGET to development, test or isolated-demo.");
  const mode = parsedMode.data;
  if (mode !== "isolated-demo" && mode !== source.NODE_ENV) reject("DEMO_ADMIN_TARGET must match NODE_ENV or identify an isolated demo.");
  const email = z.email().max(320).safeParse((source.DEMO_ADMIN_EMAIL || "admin.demo@example.com").trim().toLowerCase());
  if (!email.success) return reject("DEMO_ADMIN_EMAIL must be a valid address.");
  const database = source.DEMO_ADMIN_SQL_DATABASE?.trim();
  const server = source.DEMO_ADMIN_SQL_SERVER?.trim();
  const configuredUrl = source.DEMO_ADMIN_SUPABASE_ORIGIN?.trim();
  const activeUrl = activeSupabaseUrl;
  if (!database || !server || !configuredUrl || !activeUrl || !source.SUPABASE_SERVICE_ROLE_KEY) {
    return reject("Set both target allowlists and configure the isolated Supabase URL and service-role credential.");
  }
  if (/prod(?:uction)?(?:$|[-_\\./])/i.test(database) || ["master", "model", "tempdb", "msdb"].includes(database.toLowerCase())) {
    reject("Production and system SQL databases are ineligible.");
  }
  const allow = z.url().safeParse(configuredUrl);
  if (!allow.success) return reject("DEMO_ADMIN_SUPABASE_ORIGIN must be a valid origin.");
  const url = new URL(allow.data);
  const active = new URL(activeUrl);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.origin !== configuredUrl || active.origin !== url.origin || active.pathname !== "/" ||
      active.username || active.password || active.search || active.hash || (!local && url.protocol !== "https:") ||
      (local && !["http:", "https:"].includes(url.protocol))) reject("The active Supabase URL must match the approved origin.");
  const password = source.DEMO_ADMIN_PASSWORD;
  if (action === "seed" && (!password || password.length < 16 || Buffer.byteLength(password) > 72 || /[\u0000-\u001f]/.test(password) ||
    new Set(password).size < 9 || !/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password))) {
    reject("Supply a strong demo password with 16–72 characters, mixed case, a number and a symbol.");
  }
  return { email: email.data, mode, database, server, origin: url.origin, password };
}

export function verifyDemoTargets(config: DemoConfig, sql: Target, supabase: Target) {
  if (sql.database?.toLowerCase() !== config.database.toLowerCase() || sql.server?.toLowerCase() !== config.server.toLowerCase() ||
      sql.mode !== config.mode || sql.origin !== config.origin || supabase.mode !== config.mode || supabase.origin !== config.origin) {
    reject("Target verification failed. Both services must have matching non-production markers.");
  }
}

export function ownsDemoIdentity(identity: Identity, email: string, owner: string) {
  return identity.email?.toLowerCase() === email && identity.app_metadata[ownershipKey] === owner && Boolean(identity.email_confirmed_at);
}

export type DemoProvider = {
  target: () => Promise<Target>;
  find: (email: string) => Promise<Identity | undefined>;
  create: (email: string, password: string, owner: string) => Promise<Identity | undefined>;
  remove: (id: string) => Promise<void>;
};

export function providerForDemo(): DemoProvider {
  const client = privateSupabase();
  return {
    async target() {
      const { data, error } = await client.from("sterling_demo_target").select("environment, project_origin").eq("id", 1).maybeSingle();
      if (error || !data) return reject("The Supabase demo target marker is unavailable.");
      return { mode: String(data.environment), origin: String(data.project_origin) };
    },
    async find(email) {
      for (let page = 1; page <= 100; page++) {
        const { data, error } = await client.auth.admin.listUsers({ page, perPage: 200 });
        if (error) return reject("Supabase could not verify the demo identity.");
        const match = data.users.find((user) => user.email?.toLowerCase() === email);
        if (match || data.users.length < 200) return match;
      }
      return reject("Supabase returned too many accounts for verified demo provisioning.");
    },
    async create(email, password, owner) {
      const { data, error } = await client.auth.admin.createUser({
        email, password, email_confirm: true, app_metadata: { [ownershipKey]: owner }, user_metadata: { name: "Demo Administrator" }
      });
      return error ? undefined : data.user ?? undefined;
    },
    async remove(id) {
      const { error } = await client.auth.admin.deleteUser(id);
      if (error) reject("Supabase cleanup could not finish. The local Admin grant is revoked. Retry cleanup.");
    }
  };
}

export async function verifyTargets(config: DemoConfig, provider: DemoProvider) {
  const [actual] = await prisma.$queryRaw<Array<{ database: string; server: string }>>`
    SELECT CAST(DB_NAME() AS nvarchar(128)) AS [database], CAST(@@SERVERNAME AS nvarchar(128)) AS [server]`;
  const marker = await prisma.demoProvisioningTarget.findUnique({ where: { id: 1 } });
  if (!actual || !marker) return reject("The SQL Server demo target marker is unavailable.");
  verifyDemoTargets(config, { ...actual, mode: marker.environment, origin: marker.supabaseOrigin }, await provider.target());
}

function withSeedLock<T>(email: string, run: (tx: Prisma.TransactionClient) => Promise<T>) {
  const resource = "Sterling:DemoAdmin:" + createHash("sha256").update(email).digest("hex");
  return prisma.$transaction(async (tx) => {
    const [lock] = await tx.$queryRaw<Array<{ result: number }>>`
      DECLARE @result int;
      EXEC @result = sp_getapplock @Resource = ${resource}, @LockMode = 'Exclusive',
        @LockOwner = 'Transaction', @LockTimeout = 10000;
      SELECT @result AS result;
    `;
    if (!lock || lock.result < 0) reject("Another demo administrator operation is running. Retry shortly.");
    return run(tx);
  }, { maxWait: 15_000, timeout: 60_000 });
}

export async function provisionDemo(config: DemoConfig, provider: DemoProvider, action: "seed" | "cleanup") {
  await verifyTargets(config, provider);
  const { email, origin } = config;
  // Persist ownership before crossing the database and Auth service boundary.
  await withSeedLock(email, async (tx) => {
    const current = await tx.demoAdminSeed.findUnique({ where: { email } });
    if (current && current.supabaseOrigin !== origin) reject("This seed belongs to another Supabase project.");
    if (action === "cleanup") {
      if (current && current.status !== "Removed") {
        if (current.localUserId) {
          await tx.roleAssignment.deleteMany({ where: { userId: current.localUserId, role: "Admin" } });
          await tx.user.update({ where: { id: current.localUserId }, data: { status: removedUserStatus } });
        }
        await tx.demoAdminSeed.update({ where: { email }, data: { status: "Removing" } });
      }
      return;
    }
    if (current?.status === "Removing") reject("Complete the pending cleanup before creating the demo account.");
    const unrelated = await tx.user.findFirst({ where: {
      email, status: { not: removedUserStatus }, id: current?.localUserId ? { not: current.localUserId } : undefined
    } });
    if (unrelated) reject("The email belongs to an unrelated SQL account. Choose a dedicated demo address.");
    if (!current) await tx.demoAdminSeed.create({ data: { email, owner: randomUUID(), supabaseOrigin: origin } });
    else if (current.status === "Removed") await tx.demoAdminSeed.update({
      where: { email }, data: { status: "Pending", supabaseSubject: null, localUserId: null, owner: randomUUID() }
    });
  });
  await withSeedLock(email, async (tx) => {
    const record = await tx.demoAdminSeed.findUnique({ where: { email } });
    if (!record || record.status === "Removed") return;
    if ((action === "cleanup") !== (record.status === "Removing")) reject("The demo operation changed. Retry the original command.");
    let identity = await provider.find(email);
    if (identity && (!ownsDemoIdentity(identity, email, record.owner) || (record.supabaseSubject && record.supabaseSubject !== identity.id))) {
      reject("The Supabase account is unrelated to the recorded seed. It was left intact.");
    }
    if (action === "cleanup") {
      if (identity) await provider.remove(identity.id);
      await tx.demoAdminSeed.update({ where: { email }, data: { status: "Removed" } });
      await tx.auditLog.create({ data: auditData({ actorUserId: record.localUserId ?? undefined, action: "DemoAdminCleanedUp", entityType: "DemoAdmin", entityId: record.localUserId ?? undefined }) });
      return;
    }
    if (record.status === "Active" && !identity) reject("The active seed has no matching Supabase identity. Use cleanup before reprovisioning.");
    if (!identity) {
      if (!config.password) return reject("DEMO_ADMIN_PASSWORD is required to create the seed-owned identity.");
      identity = await provider.create(email, config.password, record.owner) ?? await provider.find(email);
    }
    if (!identity || !ownsDemoIdentity(identity, email, record.owner)) return reject("Supabase did not confirm a seed-owned identity. Retry provisioning.");
    const subject = identity.id;
    const conflicting = await tx.user.findUnique({ where: { supabaseSubject: subject } });
    if (conflicting && conflicting.id !== record.localUserId) {
      reject("The Supabase subject belongs to an unrelated SQL account. Its role was left intact.");
    }
    const user = record.localUserId
      ? await tx.user.update({ where: { id: record.localUserId }, data: { email, supabaseSubject: subject, status: "Active" } })
      : await tx.user.create({ data: { email, supabaseSubject: subject } });
    await tx.userProfile.upsert({ where: { userId: user.id }, update: {},
      create: { userId: user.id, firstName: "Demo", lastName: "Administrator", timezone: env.BUSINESS_TIMEZONE } });
    for (const role of ["Client", "Admin"] as const) {
      await tx.roleAssignment.upsert({ where: { userId_role: { userId: user.id, role } }, update: {}, create: { userId: user.id, role } });
    }
    await tx.demoAdminSeed.update({ where: { email }, data: { status: "Active", localUserId: user.id, supabaseSubject: subject } });
    if (record.status !== "Active") {
      await tx.auditLog.create({ data: auditData({ actorUserId: user.id, action: "DemoAdminProvisioned", entityType: "DemoAdmin", entityId: user.id }) });
    }
  });
}

export function cliDemoAction(value?: string) {
  const action = actionInput.safeParse(value);
  return action.success ? action.data : reject("Choose the seed or cleanup command.");
}
