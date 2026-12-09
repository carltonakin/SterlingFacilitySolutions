import { randomBytes, randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { hashPortalAdminPassword } from "../src/services/portal-admin-auth.js";

let userId: string | undefined;

afterAll(async () => {
  if (userId) {
    await prisma.roleAssignment.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
  }
  await prisma.$disconnect();
});

it("signs in a SQL Server admin, checks access on every request, and revokes a signed-out session", async () => {
  const subject = randomUUID();
  const username = `${subject}@example.invalid`;
  const password = randomBytes(32).toString("base64url");
  const user = await prisma.user.create({ data: { email: username, supabaseSubject: `portal-admin:${subject}` } });
  userId = user.id;
  await prisma.roleAssignment.create({ data: { userId, role: "Admin" } });
  const passwordHash = await hashPortalAdminPassword(password);
  await prisma.$executeRaw`INSERT INTO dbo.portal_admin_credentials (user_id, password_hash) VALUES (${userId}, ${passwordHash})`;

  const app = request(createApp());
  await app.post("/api/auth/password").send({ username, password: "incorrect" }).expect(401);
  const { body } = await app.post("/api/auth/password").send({ username, password }).expect(200);
  const bearer = `Bearer ${body.data.accessToken}`;
  const profile = await app.get("/api/auth/profile").set("Authorization", bearer).expect(200);
  expect(profile.body.data).toMatchObject({ userId, roles: ["Admin"] });
  await app.get("/api/admin/dashboard").set("Authorization", bearer).expect(200);
  await app.post("/api/auth/realtime").set("Authorization", bearer).expect(200, { data: { topics: [] } });

  await app.delete("/api/auth/password").set("Authorization", bearer).expect(204);
  await app.get("/api/auth/profile").set("Authorization", bearer).expect(401);

  const second = await app.post("/api/auth/password").send({ username, password }).expect(200);
  await prisma.roleAssignment.deleteMany({ where: { userId, role: "Admin" } });
  await app.get("/api/admin/dashboard").set("Authorization", `Bearer ${second.body.data.accessToken}`).expect(401);
});
