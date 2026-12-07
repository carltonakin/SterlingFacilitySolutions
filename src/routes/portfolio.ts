import { Router } from "express";
import rateLimit from "express-rate-limit";
import sharp from "sharp";
import { z } from "zod";
import { env } from "../config/env.js";
import { auditData } from "../lib/audit.js";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { privateSupabase } from "../services/supabase-service.js";
import { lockSchedule, scheduleTransaction } from "../services/scheduling-service.js";

export const publicPortfolioRouter = Router();
export const adminPortfolioRouter = Router();
const bucket = () => privateSupabase().storage.from(env.SUPABASE_STORAGE_BUCKET);
const mediaLimit = Math.min(env.UPLOAD_SIZE_LIMIT, 10_485_760);
const publicFields = { id: true, title: true, caption: true } as const;
const publicLimiter = rateLimit({ windowMs: 60_000, limit: 36, standardHeaders: "draft-8", legacyHeaders: false });
const publishLimiter = rateLimit({ windowMs: 60_000, limit: 6, standardHeaders: "draft-8", legacyHeaders: false });

async function cleanImage(storage: ReturnType<typeof bucket>, path: string) {
  const { data, error } = await storage.download(path);
  if (error || !data) throw new HttpError(502, "The approved image could not be read.", "STORAGE_PROVIDER_ERROR");
  if (data.size > mediaLimit) throw new HttpError(422, "The approved image exceeds the publication size limit.", "IMAGE_SIZE_LIMIT");
  try {
    const image = sharp(Buffer.from(await data.arrayBuffer()), { limitInputPixels: 32_000_000, failOn: "warning", autoOrient: true });
    const metadata = await image.metadata();
    if (!metadata.format || !["jpeg", "png", "webp"].includes(metadata.format)) {
      throw new Error("Unsupported publication format.");
    }
    return await image.resize({ width: 1600, height: 1200, fit: "inside", withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
  } catch {
    throw new HttpError(422, "Use an undamaged JPEG, PNG, or WebP image.", "IMAGE_INVALID");
  }
}

publicPortfolioRouter.get("/", async (_request, response) => {
  const data = await prisma.portfolioComparison.findMany({
    where: { isPublished: true }, select: publicFields, orderBy: { publishedAt: "desc" }, take: 8
  });
  response.json({ data });
});

publicPortfolioRouter.get("/:id/:side", publicLimiter, async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const side = z.enum(["before", "after"]).parse(request.params.side);
  const photo = await prisma.portfolioComparison.findFirst({
    where: { id, isPublished: true }, select: { beforePath: true, afterPath: true }
  });
  if (!photo) throw new HttpError(404, "Comparison image not found.", "NOT_FOUND");
  const { data, error } = await bucket().download(side === "before" ? photo.beforePath : photo.afterPath);
  if (error || !data) throw new HttpError(502, "The comparison image is unavailable.", "STORAGE_PROVIDER_ERROR");
  response.type("webp").send(Buffer.from(await data.arrayBuffer()));
});

adminPortfolioRouter.get("/jobs/:id/portfolio", async (request, response) => {
  const jobId = z.uuid().parse(request.params.id);
  const data = await prisma.portfolioComparison.findUnique({
    where: { jobId }, select: { ...publicFields, isPublished: true, publishedAt: true }
  });
  response.json({ data });
});

adminPortfolioRouter.post("/jobs/:id/portfolio", publishLimiter, async (request, response) => {
  const jobId = z.uuid().parse(request.params.id);
  const input = z.strictObject({
    beforeId: z.uuid(), afterId: z.uuid(), title: z.string().trim().min(3).max(140),
    caption: z.string().trim().max(350).optional(), publicationPermission: z.literal(true)
  }).parse(request.body);
  const actorUserId = request.auth!.userId;
  const [before, after] = await Promise.all([
    prisma.jobMedia.findFirst({ where: { id: input.beforeId, jobId, mediaType: "Before", status: "Approved" }, select: { storagePath: true } }),
    prisma.jobMedia.findFirst({ where: { id: input.afterId, jobId, mediaType: "After", status: "Approved" }, select: { storagePath: true } })
  ]);
  if (!before || !after) throw new HttpError(422, "Select approved before and after photos from this job.", "APPROVED_PHOTOS_REQUIRED");
  const storage = bucket();
  const imageBefore = await cleanImage(storage, before.storagePath);
  const imageAfter = await cleanImage(storage, after.storagePath);
  const id = crypto.randomUUID();
  const prefix = `public-comparisons/${id}`;
  const beforePath = `${prefix}/before.webp`;
  const afterPath = `${prefix}/after.webp`;
  const uploads = await Promise.all([
    storage.upload(beforePath, imageBefore, { contentType: "image/webp", upsert: false }),
    storage.upload(afterPath, imageAfter, { contentType: "image/webp", upsert: false })
  ]);
  if (uploads.some(({ error }) => error)) {
    const successful = [beforePath, afterPath].filter((_, index) => !uploads[index]?.error);
    if (successful.length) await storage.remove(successful);
    throw new HttpError(502, "The public copies could not be prepared.", "STORAGE_PROVIDER_ERROR");
  }
  const data = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const [first, second] = await Promise.all([
      tx.jobMedia.findFirst({ where: { id: input.beforeId, jobId, status: "Approved" } }),
      tx.jobMedia.findFirst({ where: { id: input.afterId, jobId, status: "Approved" } })
    ]);
    if (!first || !second) throw new HttpError(409, "The photo approval changed. Refresh and try again.", "PHOTO_STATUS_CHANGED");
    const values = {
      beforeId: input.beforeId, afterId: input.afterId, title: input.title, caption: input.caption ?? null,
      beforePath, afterPath, publishedBy: actorUserId, publishedAt: new Date(), isPublished: true
    };
    const row = await tx.portfolioComparison.upsert({
      where: { jobId }, create: { id, jobId, ...values }, update: values, select: publicFields
    });
    await tx.auditLog.create({ data: auditData({
      actorUserId, action: "PortfolioComparisonPublished", entityType: "PortfolioComparison", entityId: row.id,
      changes: { jobId, publicationPermission: true }, ip: request.ip
    }) });
    return row;
  }, scheduleTransaction);
  response.status(201).json({ data });
});

adminPortfolioRouter.patch("/jobs/:id/portfolio/withdraw", async (request, response) => {
  const jobId = z.uuid().parse(request.params.id);
  await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const row = await tx.portfolioComparison.findUnique({ where: { jobId }, select: { id: true } });
    if (!row) throw new HttpError(404, "Comparison not found.", "NOT_FOUND");
    await tx.portfolioComparison.update({ where: { id: row.id }, data: { isPublished: false } });
    await tx.auditLog.create({ data: auditData({
      actorUserId: request.auth!.userId, action: "PortfolioComparisonWithdrawn", entityType: "PortfolioComparison", entityId: row.id, ip: request.ip
    }) });
  }, scheduleTransaction);
  response.status(204).end();
});
