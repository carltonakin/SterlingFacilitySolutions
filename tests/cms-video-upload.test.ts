import { readFile } from "node:fs/promises";
import express from "express";
import request from "supertest";
import { expect, it, vi } from "vitest";
import { adminMediaRouter } from "../src/routes/cms-media.js";
import { errorHandler } from "../src/middleware/error.js";

const fixture = vi.hoisted(() => ({
  id: "10000000-0000-4000-8000-000000000001",
  files: new Map<string, { declaredSize: number; storedSize: number }>(),
  row: {} as Record<string, unknown>,
  updatedAt: new Date(0)
}));

vi.mock("../src/lib/prisma.js", () => ({
  prisma: {
    cmsMedia: {
      findMany: async () => [],
      count: async () => 0,
      findFirst: async () => ({ updatedAt: fixture.updatedAt, objectPath: null, mimeType: null, hasAudio: false })
    },
    $transaction: async (run: (transaction: object) => unknown) => run({
      $queryRaw: async () => [{ result: 0 }],
      $executeRaw: async (_sql: TemplateStringsArray, chunk: Uint8Array, objectPath: string) => {
        const file = fixture.files.get(objectPath);
        if (!file) return 0;
        file.storedSize += chunk.length;
        return 1;
      },
      testimonial: { count: async () => 0 },
      cmsMediaReference: { count: async () => 0 },
      cmsMediaFile: {
        create: async ({ data }: { data: { objectPath: string; byteLength: number; bytes: Uint8Array } }) => {
          fixture.files.set(data.objectPath, { declaredSize: data.byteLength, storedSize: data.bytes.length });
        }
      },
      cmsMedia: {
        updateMany: async ({ data }: { data: Record<string, unknown> }) => {
          fixture.row = data;
          return { count: 1 };
        },
        findUniqueOrThrow: async () => ({ id: fixture.id, ...fixture.row })
      },
      auditLog: { create: async () => ({}) }
    })
  }
}));

vi.mock("../src/services/supabase-service.js", () => ({
  privateSupabase: () => { throw new Error("New Media Library uploads should use SQL Server."); }
}));

it("stores a video at 100 MiB and rejects uploads above each media type's limit", async () => {
  const app = express();
  app.use((req, _res, next) => {
    req.auth = { userId: fixture.id, subject: "media-test", email: "media@example.invalid", roles: ["Admin"] };
    next();
  });
  app.use(adminMediaRouter, errorHandler);
  const media = request(app);
  const listing = await media.get("/");
  expect(listing.status).toBe(200);
  const videoLimit = 104_857_600;
  expect(listing.body.uploadLimits).toEqual({ video: videoLimit, image: 8_388_608, captions: 262_144 });

  const clip = await readFile("tests/fixtures/media/silent-h264.mp4");
  const bytes = Buffer.alloc(videoLimit + 1);
  clip.copy(bytes);
  // A valid MP4 free-space box pads the fixture without adding another video stream.
  bytes.writeUInt32BE(videoLimit - clip.length, clip.length);
  bytes.write("free", clip.length + 4, "ascii");
  const url = "/" + fixture.id + "/asset";

  const allowed = await media.put(url).type("video/mp4").send(bytes.subarray(0, videoLimit));
  expect(allowed.status).toBe(200);
  expect(allowed.body.data).toMatchObject({ mimeType: "video/mp4", imageBytes: videoLimit, durationMs: 1000 });
  const tooLarge = await media.put(url).type("video/mp4").send(bytes);
  expect(tooLarge.status).toBe(413);
  expect(tooLarge.body.error.code).toBe("UPLOAD_TOO_LARGE");
  expect((await media.put(url).type("image/png").send(bytes.subarray(0, 8_388_609))).status).toBe(413);
  expect((await media.put(url).type("text/vtt").send(bytes.subarray(0, 262_145))).status).toBe(413);
  expect(fixture.row.objectPath).toMatch(/^sql\/cms\//);
  expect([...fixture.files.values()]).toEqual([{ declaredSize: videoLimit, storedSize: videoLimit }]);
}, 30_000);
