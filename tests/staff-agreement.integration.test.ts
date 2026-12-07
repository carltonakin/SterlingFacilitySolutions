import { afterAll, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { jwtVerify, SignJWT } from "jose";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import sharp from "sharp";

const files = vi.hoisted(() => new Map<string, Buffer>());
vi.mock("../src/services/supabase-service.js", () => ({
  privateSupabase: () => ({
    storage: {
      from: () => ({
        upload: async (path: string, bytes: Buffer) => {
          files.set(path, Buffer.from(bytes));
          return { error: null };
        },
        createSignedUrl: async (path: string) => files.has(path)
          ? { data: { signedUrl: "https://storage.example.invalid/test-signed-document" }, error: null }
          : { data: null, error: new Error("Missing fixture") },
        download: async (path: string) => {
          const bytes = files.get(path);
          return bytes ? { data: new Blob([Uint8Array.from(bytes)]), error: null } : { data: null, error: new Error("Missing test image") };
        },
        remove: async (paths: string[]) => {
          paths.forEach((path) => files.delete(path));
          return { error: null };
        }
      })
    }
  })
}));

const jwtKey = crypto.getRandomValues(new Uint8Array(32));
const app = createApp({ identityVerifier: async (token) => (await jwtVerify(token, jwtKey, {
  audience: "authenticated", algorithms: ["HS256"]
})).payload });
const bearer = { type: "bearer" as const };
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/dYsAAAAASUVORK5CYII=";

async function actor(role: "Client" | "Admin") {
  const subject = crypto.randomUUID();
  const email = `${subject}@example.invalid`;
  const user = await prisma.user.create({ data: { supabaseSubject: subject, email } });
  await prisma.roleAssignment.create({ data: { userId: user.id, role } });
  const token = await new SignJWT({ email }).setSubject(subject).setAudience("authenticated")
    .setProtectedHeader({ alg: "HS256" }).setExpirationTime("10m").sign(jwtKey);
  return { user, token };
}

afterAll(() => prisma.$disconnect());

describe("staff agreements with a storage test double", () => {
  it("issues a versioned agreement and records one private signed document", async () => {
    files.clear();
    const admin = await actor("Admin");
    const signer = await actor("Client");
    const outsider = await actor("Client");
    const staff = await Promise.all([signer, outsider].map(({ user }) => prisma.staffProfile.create({
      data: { userId: user.id, employeeNumber: `TEST-${crypto.randomUUID().slice(0, 20)}` }
    })));
    const id = staff[0]!.id;
    const name = `Synthetic Staff Agreement ${crypto.randomUUID()}`;
    try {
      const template = await request(app).post("/api/admin/contracts/templates").auth(admin.token, bearer).send({
        scope: "Staff", name, body: "Synthetic staff agreement for {{staffName}}. This text is solely a test fixture."
      });
      expect(template.status).toBe(201);
      const issued = await request(app).post(`/api/admin/staff/${id}/agreements`).auth(admin.token, bearer).send({ templateId: template.body.data.id });
      expect(issued.status).toBe(201);
      const path = `/api/cleaner/onboarding/agreements/${issued.body.data.id}`;
      const input = { signerName: "Synthetic Signer", consent: true, signatureData: png };
      expect((await request(app).post(`${path}/sign`).auth(outsider.token, bearer).send(input)).status).toBe(404);
      expect((await request(app).post(`${path}/sign`).auth(signer.token, bearer).send({ ...input, consent: false })).status).toBe(400);
      const result = await request(app).post(`${path}/sign`).auth(signer.token, bearer).send(input);
      expect(result.status, JSON.stringify(result.body)).toBe(201);
      const duplicate = await request(app).post(`${path}/sign`).auth(signer.token, bearer).send(input);
      expect(duplicate.status).toBe(200);
      const saved = await prisma.staffAgreement.findUniqueOrThrow({ where: { id: issued.body.data.id } });
      expect(saved).toMatchObject({ status: "Signed", templateVersion: 1, signerUserId: signer.user.id, signerName: "Synthetic Signer" });
      expect(saved.documentHash).toMatch(/^[a-f0-9]{64}$/);
      expect(files.get(saved.executedDocumentPath!)?.subarray(0, 5).toString()).toBe("%PDF-");
      expect(files.size).toBe(2);
      expect((await request(app).get(`${path}/document`).auth(signer.token, bearer)).status).toBe(200);
      expect((await request(app).get(`${path}/document`).auth(outsider.token, bearer)).status).toBe(404);
    } finally {
      const ids = staff.map(({ id }) => id);
      const agreements = await prisma.staffAgreement.findMany({ where: { staffId: { in: ids } }, select: { id: true } });
      await prisma.notificationOutbox.deleteMany({ where: { aggregateId: { in: agreements.map(({ id }) => id) } } });
      await prisma.staffAgreement.deleteMany({ where: { staffId: { in: ids } } });
      await prisma.staffOnboardingProgress.deleteMany({ where: { staffId: { in: ids } } });
      await prisma.staffProfile.deleteMany({ where: { id: { in: ids } } });
      await prisma.contractTemplate.deleteMany({ where: { name, scope: "Staff" } });
      const users = [admin.user.id, signer.user.id, outsider.user.id];
      await prisma.auditLog.deleteMany({ where: { actorUserId: { in: users } } });
      await prisma.roleAssignment.deleteMany({ where: { userId: { in: users } } });
      await prisma.userProfile.deleteMany({ where: { userId: { in: users } } });
      await prisma.user.deleteMany({ where: { id: { in: users } } });
    }
  });
});

describe("portfolio publication with a storage test double", () => {
  it("publishes only approved selections and removes their public access after withdrawal", async () => {
    files.clear();
    const admin = await actor("Admin");
    const staff = await prisma.staffProfile.create({ data: { userId: admin.user.id, employeeNumber: `TEST-${crypto.randomUUID().slice(0, 20)}` } });
    const client = await prisma.client.create({ data: { name: "Synthetic portfolio", email: "portfolio@example.invalid" } });
    const property = await prisma.property.create({ data: {
      clientId: client.id, label: "Synthetic site", address1: "1 Example Way", city: "Example", region: "MD", postalCode: "00000"
    } });
    const job = await prisma.job.create({ data: {
      reference: `TEST-PORT-${crypto.randomUUID().slice(0, 20)}`, clientId: client.id, propertyId: property.id,
      status: "Completed", scheduledStart: new Date(Date.now() - 7200_000), scheduledEnd: new Date(Date.now() - 3600_000)
    } });
    const image = await sharp({ create: { width: 6, height: 6, channels: 3, background: "#113355" } })
      .withExif({ IFD0: { Artist: "QA Metadata" } }).jpeg().toBuffer();
    const photos = await Promise.all(["Before", "After"].map(async (mediaType) => {
      const storagePath = `synthetic/${mediaType}.jpg`;
      files.set(storagePath, image);
      return prisma.jobMedia.create({ data: {
        jobId: job.id, staffId: staff.id, mediaType, storagePath, mimeType: "image/jpeg",
        sizeBytes: BigInt(image.length), status: mediaType === "Before" ? "Approved" : "PendingReview"
      } });
    }));
    try {
      const path = `/api/admin/jobs/${job.id}/portfolio`;
      const input = { beforeId: photos[0]!.id, afterId: photos[1]!.id, title: "Synthetic comparison", publicationPermission: true };
      expect((await request(app).post(path).auth(admin.token, bearer).send(input)).status).toBe(422);
      await prisma.jobMedia.update({ where: { id: photos[1]!.id }, data: { status: "Approved" } });
      expect((await request(app).post(path).auth(admin.token, bearer).send({ ...input, publicationPermission: false })).status).toBe(400);
      const published = await request(app).post(path).auth(admin.token, bearer).send(input);
      expect(published.status, JSON.stringify(published.body)).toBe(201);
      const row = await prisma.portfolioComparison.findUniqueOrThrow({ where: { jobId: job.id } });
      expect((await sharp(files.get(row.beforePath)!).metadata()).exif).toBeUndefined();
      expect(published.body.data).not.toHaveProperty("beforePath");
      const publicPath = `/api/public/portfolio/${row.id}/before`;
      const copy = await request(app).get(publicPath);
      expect(copy.status).toBe(200);
      expect(copy.headers["content-type"]).toBe("image/webp");
      expect((await request(app).patch(`${path}/withdraw`).auth(admin.token, bearer).send({})).status).toBe(204);
      expect((await request(app).get(publicPath)).status).toBe(404);
    } finally {
      const row = await prisma.portfolioComparison.findUnique({ where: { jobId: job.id }, select: { id: true } });
      if (row) {
        await prisma.auditLog.deleteMany({ where: { entityType: "PortfolioComparison", entityId: row.id } });
        await prisma.portfolioComparison.delete({ where: { id: row.id } });
      }
      await prisma.jobMedia.deleteMany({ where: { jobId: job.id } });
      await prisma.job.delete({ where: { id: job.id } });
      await prisma.property.delete({ where: { id: property.id } });
      await prisma.client.delete({ where: { id: client.id } });
      await prisma.staffProfile.delete({ where: { id: staff.id } });
      await prisma.roleAssignment.deleteMany({ where: { userId: admin.user.id } });
      await prisma.userProfile.deleteMany({ where: { userId: admin.user.id } });
      await prisma.user.delete({ where: { id: admin.user.id } });
    }
  });
});
