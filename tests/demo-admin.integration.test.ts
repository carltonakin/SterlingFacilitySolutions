import { jwtVerify, SignJWT } from "jose";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { demoConfig, provisionDemo, verifyDemoTargets, type DemoConfig, type DemoProvider } from "../src/services/demo-admin.js";

const origin = "https://sterling-demo-fixture.example.invalid";
const validEnvironment = {
  NODE_ENV: "test", SEED_DEMO_ADMIN: "true", DEMO_ADMIN_TARGET: "test", DEMO_ADMIN_SQL_SERVER: "Synthetic",
  DEMO_ADMIN_SQL_DATABASE: "SterlingTest", DEMO_ADMIN_SUPABASE_ORIGIN: origin,
  SUPABASE_SERVICE_ROLE_KEY: "_fixture_", DEMO_ADMIN_PASSWORD: crypto.randomUUID() + "-Aa7!"
};

afterAll(() => prisma.$disconnect());

describe("demo administrator safeguards", () => {
  it("requires explicit opt-in, rejects production and verifies both independently approved destinations", () => {
    expect(demoConfig(validEnvironment, "seed", origin).email).toBe("admin.demo@example.com");
    expect(() => demoConfig({ ...validEnvironment, SEED_DEMO_ADMIN: "false" }, "seed", origin)).toThrow(/disabled/);
    expect(() => demoConfig({ ...validEnvironment, NODE_ENV: "production" }, "seed", origin)).toThrow(/Production/);
    expect(() => demoConfig({ ...validEnvironment, DEMO_ADMIN_SQL_DATABASE: "Sterling-production" }, "seed", origin)).toThrow(/Production/);
    expect(() => demoConfig({ ...validEnvironment, DEMO_ADMIN_PASSWORD: undefined }, "seed", origin)).toThrow(/strong demo password/);
    expect(() => demoConfig({ ...validEnvironment, SUPABASE_SERVICE_ROLE_KEY: undefined }, "seed", origin)).toThrow(/service-role/);
    expect(() => demoConfig(validEnvironment, "seed", "https://other.example.invalid")).toThrow(/approved origin/);
    const cfg = demoConfig(validEnvironment, "seed", origin);
    const target = { database: cfg.database, server: cfg.server, mode: "test", origin };
    expect(() => verifyDemoTargets(cfg, target, target)).not.toThrow();
    expect(() => verifyDemoTargets(cfg, { ...target, database: "Other" }, target)).toThrow(/verification failed/);
    expect(() => verifyDemoTargets(cfg, target, { ...target, mode: "production" })).toThrow(/verification failed/);
  });

  it("provisions one owned identity, uses existing Admin authorization, refuses unrelated users and revokes access on cleanup", { timeout: 60_000 }, async () => {
    const [host] = await prisma.$queryRaw<Array<{ database: string; server: string }>>`
      SELECT CAST(DB_NAME() AS nvarchar(128)) AS [database], CAST(@@SERVERNAME AS nvarchar(128)) AS [server]`;
    const email = "demo-fixture-" + crypto.randomUUID() + "@example.invalid";
    const unrelated = "unrelated-demo-" + crypto.randomUUID() + "@example.invalid";
    const config: DemoConfig = { ...host!, email, origin, mode: "test", password: validEnvironment.DEMO_ADMIN_PASSWORD };
    const accounts = new Map<string, Awaited<ReturnType<DemoProvider["find"]>>>();
    accounts.set(unrelated, { id: crypto.randomUUID(), email: unrelated, app_metadata: {}, email_confirmed_at: new Date().toISOString() });
    const provider: DemoProvider = {
      target: async () => ({ mode: "test", origin }),
      find: async (email) => accounts.get(email),
      create: vi.fn(async (email, _password, owner) => {
        const user = { id: crypto.randomUUID(), email, app_metadata: { sterling_demo_owner: owner }, email_confirmed_at: new Date().toISOString() };
        accounts.set(email, user);
        return user;
      }),
      remove: async (id) => { for (const [email, user] of accounts) if (user?.id === id) accounts.delete(email); }
    };
    const existingMarker = await prisma.demoProvisioningTarget.findUnique({ where: { id: 1 } });
    if (existingMarker) throw Error("Run this demo seed integration test on a development database without an operator demo marker.");
    await prisma.demoProvisioningTarget.create({ data: { id: 1, environment: "test", supabaseOrigin: origin } });
    try {
      await provisionDemo(config, provider, "seed");
      const first = await prisma.demoAdminSeed.findUniqueOrThrow({ where: { email } });
      await provisionDemo(config, provider, "seed");
      expect(provider.create).toHaveBeenCalledTimes(1);
      expect(await prisma.userProfile.count({ where: { userId: first.localUserId!, firstName: "Demo", lastName: "Administrator" } })).toBe(1);
      expect(await prisma.roleAssignment.count({ where: { userId: first.localUserId!, role: "Admin" } })).toBe(1);
      const key = crypto.getRandomValues(new Uint8Array(32));
      const token = await new SignJWT({ email }).setSubject(first.supabaseSubject!).setProtectedHeader({ alg: "HS256" }).setExpirationTime("5m").sign(key);
      const app = createApp({ identityVerifier: async (value) => (await jwtVerify(value, key, { algorithms: ["HS256"] })).payload });
      expect((await request(app).get("/api/admin/cms/hero-settings").auth(token, { type: "bearer" })).status).toBe(200);
      await expect(provisionDemo({ ...config, email: unrelated }, provider, "seed")).rejects.toThrow(/unrelated/);
      expect(await prisma.user.count({ where: { email: unrelated } })).toBe(0);
      expect(accounts.has(unrelated)).toBe(true);
      await provisionDemo(config, provider, "cleanup");
      await provisionDemo(config, provider, "cleanup");
      expect(accounts.has(email)).toBe(false);
      expect((await request(app).get("/api/admin/cms/hero-settings").auth(token, { type: "bearer" })).status).toBe(403);
      await provisionDemo(config, provider, "seed");
      const reissued = await prisma.demoAdminSeed.findUniqueOrThrow({ where: { email } });
      expect(reissued.supabaseSubject).not.toBe(first.supabaseSubject);
      expect((await request(app).get("/api/auth/profile").auth(token, { type: "bearer" })).status).toBe(403);
    } finally {
      const fixtures = await prisma.user.findMany({ where: { email }, select: { id: true } });
      const ids = { in: fixtures.map(({ id }) => id) };
      await prisma.auditLog.deleteMany({ where: { actorUserId: ids } });
      await prisma.roleAssignment.deleteMany({ where: { userId: ids } });
      await prisma.userProfile.deleteMany({ where: { userId: ids } });
      await prisma.user.deleteMany({ where: { id: ids } });
      await prisma.demoAdminSeed.deleteMany({ where: { email: { in: [email, unrelated] }, supabaseOrigin: origin } });
      await prisma.demoProvisioningTarget.deleteMany({ where: { id: 1, supabaseOrigin: origin } });
    }
  });
});
