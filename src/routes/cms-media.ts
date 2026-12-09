import { randomUUID } from "node:crypto";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { raw, Router, type Request, type Response } from "express";
import rateLimit from "express-rate-limit";
import sharp from "sharp";
import { z } from "zod";
import { cleanCaptions, imageTypes, inspectVideo, websiteVideoTypes } from "../domain/website-media.js";
import { env } from "../config/env.js";
import { auditData } from "../lib/audit.js";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { lockCms } from "../services/cms-service.js";
import { readCmsMediaFile, sqlCmsMediaPrefix, writeCmsMediaFile } from "../services/cms-storage.js";
import { privateSupabase } from "../services/supabase-service.js";

export const adminMediaRouter = Router();
export const publicMediaRouter = Router();
const uploadLimits = {
  video: env.WEBSITE_VIDEO_SIZE_LIMIT,
  image: Math.min(env.UPLOAD_SIZE_LIMIT, 8 * 1024 * 1024),
  captions: Math.min(env.UPLOAD_SIZE_LIMIT, 256 * 1024)
};
const details = z.strictObject({
  title: z.string().trim().min(1).max(160),
  altText: z.string().trim().max(300)
});
const fields = {
  id: true, title: true, altText: true, width: true, height: true,
  imageBytes: true, mimeType: true, durationMs: true, hasAudio: true, isArchived: true, updatedAt: true
} as const;
const transaction = { maxWait: 15_000, timeout: 15_000 };

adminMediaRouter.get("/", async (request, response) => {
  const { q, status, page, kind } = z.object({
    q: z.string().trim().max(120).optional(), status: z.enum(["Active", "Archived", "All"]).default("Active"),
    kind: z.enum(["image", "video", "text"]).optional(),
    page: z.coerce.number().int().min(1).max(1000).default(1)
  }).parse(request.query);
  const where = { isArchived: status === "All" ? undefined : status === "Archived", title: q ? { contains: q } : undefined,
    mimeType: kind ? { startsWith: kind + "/" } : undefined };
  const [data, total] = await Promise.all([
    prisma.cmsMedia.findMany({ where, select: fields, take: 30, skip: (page - 1) * 30, orderBy: [{ updatedAt: "desc" }, { id: "desc" }] }),
    prisma.cmsMedia.count({ where })
  ]);
  response.json({ data, uploadLimits, pagination: { page, pageSize: 30, total } });
});

adminMediaRouter.get("/options", async (request, response) => {
  const { q, ids } = z.object({
    q: z.string().trim().max(120).optional(),
    ids: z.string().optional().transform((value) => value?.split(",") ?? []).pipe(z.array(z.uuid()).max(34))
  }).parse(request.query);
  const ready = { isArchived: false, objectPath: { not: null } } as const;
  const [matches, selected] = await Promise.all([
    prisma.cmsMedia.findMany({ where: { ...ready, title: q ? { contains: q } : undefined }, select: fields, orderBy: { title: "asc" }, take: 100 }),
    ids.length ? prisma.cmsMedia.findMany({ where: { ...ready, id: { in: ids } }, select: fields }) : []
  ]);
  const unique = new Map([...selected, ...matches].map((row) => [row.id, row]));
  response.json({ data: [...unique.values()] });
});

adminMediaRouter.post("/", async (request, response) => {
  const values = details.parse(request.body);
  response.status(201).json({ data: await prisma.cmsMedia.create({ data: { ...values, editedBy: request.auth!.userId }, select: fields }) });
});

adminMediaRouter.patch("/:id", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { isArchived, ...values } = details.extend({ isArchived: z.boolean() }).parse(request.body);
  const actorUserId = request.auth!.userId;
  const data = await prisma.$transaction(async (tx) => {
    await lockCms(tx);
    const before = await tx.cmsMedia.findUnique({ where: { id }, select: fields });
    if (!before) throw new HttpError(404, "Media item not found.", "NOT_FOUND");
    if (isArchived && await isReferenced(tx, id)) {
      throw new HttpError(409, "Detach this asset from drafts and published content before archiving it.", "MEDIA_REFERENCED");
    }
    const row = await tx.cmsMedia.update({ where: { id }, data: { ...values, isArchived, editedBy: actorUserId }, select: fields });
    await tx.auditLog.create({ data: auditData({ actorUserId, action: "CmsMediaChanged", entityType: "CmsMedia", entityId: id, ip: request.ip }) });
    return row;
  }, transaction);
  response.json({ data });
});

const uploadLimiter = rateLimit({ windowMs: 60_000, limit: 15, standardHeaders: "draft-8", legacyHeaders: false });
const parseCmsUpload = [
  raw({ type: [...websiteVideoTypes], limit: uploadLimits.video, inflate: false }),
  raw({ type: Object.keys(imageTypes), limit: uploadLimits.image, inflate: false }),
  raw({ type: "text/vtt", limit: uploadLimits.captions, inflate: false })
];
adminMediaRouter.put(["/:id/image", "/:id/asset"], uploadLimiter, ...parseCmsUpload, async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const mime = z.enum(["image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm", "text/vtt"]).safeParse(request.header("Content-Type")?.split(";")[0]);
  if (!mime.success || !Buffer.isBuffer(request.body)) throw new HttpError(415, "Use JPEG, PNG, WebP, MP4, WebM or WebVTT.", "UNSUPPORTED_MEDIA");
  const initial = await prisma.cmsMedia.findFirst({
    where: { id, isArchived: false },
    select: { updatedAt: true, mimeType: true, hasAudio: true, objectPath: true, thumbnailPath: true }
  });
  if (!initial) throw new HttpError(404, "Active media item not found.", "NOT_FOUND");
  if (initial.objectPath?.startsWith("bundled/")) throw new HttpError(409, "Upload a separate asset to replace bundled website media.", "BUNDLED_MEDIA");
  const prepared = await prepareMedia(request.body, mime.data);
  const version = sqlCmsMediaPrefix + id + "/" + randomUUID();
  const objectPath = version + "." + prepared.extension;
  const thumbnailPath = prepared.thumbnail ? version + "-small.webp" : null;
  const actorUserId = request.auth!.userId;
  const data = await prisma.$transaction(async (tx) => {
    await writeCmsMediaFile(tx, id, objectPath, prepared.data);
    if (thumbnailPath && prepared.thumbnail) await writeCmsMediaFile(tx, id, thumbnailPath, prepared.thumbnail);
    await lockCms(tx);
    if (await tx.testimonial.count({ where: { portraitId: id, isPublished: true, isSample: false } })) {
      throw new HttpError(409, "Choose a new image in the testimonial editor and confirm permission to publish it.", "PORTRAIT_IN_USE");
    }
    const kindChanged = initial.mimeType?.split("/")[0] !== prepared.mimeType.split("/")[0];
    if ((kindChanged || (!initial.hasAudio && prepared.hasAudio)) && await isReferenced(tx, id)) {
      throw new HttpError(409, "Use a new media item to change the format family or add an audio track to referenced media.", "MEDIA_REFERENCED");
    }
    const changed = await tx.cmsMedia.updateMany({
      where: { id, isArchived: false, updatedAt: initial.updatedAt, objectPath: initial.objectPath },
      data: { objectPath, thumbnailPath, mimeType: prepared.mimeType, width: prepared.width, height: prepared.height,
        imageBytes: prepared.data.length, durationMs: prepared.durationMs, hasAudio: prepared.hasAudio, editedBy: actorUserId }
    });
    if (!changed.count) throw new HttpError(409, "The media item changed during upload. Reopen it and retry.", "STALE_MEDIA");
    const obsolete = [initial.objectPath, initial.thumbnailPath].filter((key): key is string => key?.startsWith(sqlCmsMediaPrefix) ?? false);
    if (obsolete.length) await tx.cmsMediaFile.deleteMany({ where: { mediaId: id, objectPath: { in: obsolete } } });
    await tx.auditLog.create({ data: auditData({ actorUserId, action: "CmsAssetStored", entityType: "CmsMedia", entityId: id, ip: request.ip }) });
    return tx.cmsMedia.findUniqueOrThrow({ where: { id }, select: fields });
  }, { ...transaction, timeout: 120_000 });
  response.json({ data });
});

async function isReferenced(tx: import("@prisma/client").Prisma.TransactionClient, id: string) {
  return Boolean(await tx.cmsMediaReference.count({ where: { mediaId: id } }) ||
    await tx.testimonial.count({ where: { portraitId: id } }));
}

type Mime = "image/jpeg" | "image/png" | "image/webp" | "video/mp4" | "video/webm" | "text/vtt";
type Prepared = {
  data: Buffer; thumbnail?: Buffer; mimeType: string; extension: string;
  width: number | null; height: number | null; durationMs: number | null; hasAudio: boolean;
};

async function prepareMedia(bytes: Buffer, mime: Mime): Promise<Prepared> {
  if (mime === "text/vtt") {
    return { data: cleanCaptions(bytes), mimeType: mime, extension: "vtt", width: null, height: null, durationMs: null, hasAudio: false };
  }
  if (mime === "video/mp4" || mime === "video/webm") {
    return { ...inspectVideo(bytes, mime), data: bytes, mimeType: mime, extension: mime.slice(6) };
  }
  const image = sharp(bytes, { limitInputPixels: 32_000_000, failOn: "error" });
  const metadata = await image.metadata().catch(() => null);
  if (!metadata?.width || !metadata.height || metadata.format !== imageTypes[mime] || metadata.width < 100 || metadata.height < 100 || (metadata.pages ?? 1) !== 1) {
    throw new HttpError(422, "Choose a valid still image at least 100 by 100 pixels with matching file type.", "INVALID_IMAGE");
  }
  const [full, thumb] = await Promise.all([
    image.clone().autoOrient().resize(2000, 1600, { fit: "inside", withoutEnlargement: true }).webp({ quality: 83 }).toBuffer({ resolveWithObject: true }),
    image.clone().autoOrient().resize(420, 320, { fit: "inside", withoutEnlargement: true }).webp({ quality: 74 }).toBuffer()
  ]).catch(() => { throw new HttpError(422, "This image could not be decoded.", "INVALID_IMAGE"); });
  return { data: full.data, thumbnail: thumb, mimeType: "image/webp", extension: "webp",
    width: full.info.width, height: full.info.height, durationMs: null, hasAudio: false };
}

const publicImages = rateLimit({ windowMs: 60_000, limit: 180, standardHeaders: "draft-8", legacyHeaders: false });
publicMediaRouter.get("/:id", publicImages, serveAsset(true));
adminMediaRouter.get(["/:id/image", "/:id/asset"], serveAsset(false));

function serveAsset(publicView: boolean) {
  return async (request: Request, response: Response) => {
    const id = z.uuid().parse(request.params.id);
    const asset = await prisma.cmsMedia.findFirst({
      where: { id, isArchived: false, ...(publicView ? { OR: [
        { references: { some: { stage: "Published" } } },
        { testimonials: { some: { isPublished: true, approvedAt: { not: null } } } }
      ] } : {}) },
      select: { objectPath: true, thumbnailPath: true, mimeType: true }
    });
    const key = request.query.size === "small" ? asset?.thumbnailPath ?? asset?.objectPath : asset?.objectPath;
    if (!key || !asset?.mimeType) throw new HttpError(404, "Asset not found.", "NOT_FOUND");
    if (/^bundled\/(?:amaya|darius|leila)\.webp$/.test(key)) {
      response.type("image/webp").sendFile(path.resolve("assets", "sample-portraits", path.basename(key)), { cacheControl: false });
      return;
    }
    if (/^bundled\/homepage\/(?:(?:office|residential|surface-cleaning|vacuuming|glass-care)(?:-mobile)?\.webp|(?:surface-cleaning|vacuuming|glass-care)\.mp4)$/.test(key)) {
      response.type(asset.mimeType).sendFile(path.resolve("assets", "homepage-banners", path.basename(key)), { cacheControl: false });
      return;
    }
    if (key.startsWith(sqlCmsMediaPrefix)) {
      await serveSqlMedia(request, response, id, key, asset.mimeType);
      return;
    }
    // Existing Supabase items keep their URLs until the operator copies them into SQL Server.
    const { data, error } = await privateSupabase({ largeTransfer: asset.mimeType.startsWith("video/") })
      .storage.from(env.SUPABASE_STORAGE_BUCKET).download(key);
    if (error || !data) throw new HttpError(502, "The asset is temporarily unavailable.", "STORAGE_PROVIDER_ERROR");
    response.type(asset.mimeType);
    if (asset.mimeType.startsWith("video/")) {
      response.setHeader("Accept-Ranges", "bytes");
      const range = request.range(data.size, { combine: true });
      if (range === -1) { response.status(416).set("Content-Range", "bytes */" + data.size).end(); return; }
      if (Array.isArray(range) && range.type === "bytes" && range.length === 1) {
        const { start, end } = range[0]!;
        response.status(206).set("Content-Range", `bytes ${start}-${end}/${data.size}`).send(Buffer.from(await data.slice(start, end + 1).arrayBuffer()));
        return;
      }
    }
    response.send(Buffer.from(await data.arrayBuffer()));
  };
}

async function serveSqlMedia(request: Request, response: Response, mediaId: string, objectPath: string, mimeType: string) {
  const file = await prisma.cmsMediaFile.findUnique({ where: { objectPath, mediaId }, select: { byteLength: true } });
  if (!file) throw new HttpError(502, "The media file is temporarily unavailable.", "MEDIA_FILE_UNAVAILABLE");
  const size = file.byteLength;
  let start = 0;
  let end = size - 1;
  response.type(mimeType);
  if (mimeType.startsWith("video/")) {
    response.setHeader("Accept-Ranges", "bytes");
    const range = request.range(size, { combine: true });
    if (range === -1) {
      response.status(416).set("Content-Range", "bytes */" + size).end();
      return;
    }
    if (Array.isArray(range) && range.type === "bytes" && range.length === 1) {
      ({ start, end } = range[0]!);
      response.status(206).set("Content-Range", `bytes ${start}-${end}/${size}`);
    }
  }
  response.setHeader("Content-Length", String(end - start + 1));
  if (request.method === "HEAD") { response.end(); return; }
  try {
    await pipeline(Readable.from(readCmsMediaFile(objectPath, start, end), { objectMode: false }), response);
  } catch (error) {
    if (!response.destroyed) throw error;
    if (!request.aborted) request.log?.warn("Media stream closed before it finished.");
  }
}
