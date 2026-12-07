import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { auditData } from "../lib/audit.js";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { cmsKind, cmsPath, cmsSlug, defaultHeroSettings, heroSettingsInput, normalizeTransition, readContent, structuredContent } from "../domain/cms-content.js";
import { checkMedia, entryListInput, history, homepageContent, lockCms, saveDraft, syncReferences } from "../services/cms-service.js";
import { adminMediaRouter, publicMediaRouter } from "./cms-media.js";

export const adminCmsRouter = Router();
export const publicCmsRouter = Router();
adminCmsRouter.use("/media", adminMediaRouter);
publicCmsRouter.use("/media", publicMediaRouter);
publicCmsRouter.get("/home", rateLimit({ windowMs: 60_000, limit: 90 }), async (_request, response) => {
  response.json({ data: await homepageContent() });
});

const transactionOptions = { maxWait: 15_000, timeout: 15_000 };
const dto = <T extends { draft: string; published: string | null }>(row: T) => ({
  ...row, draft: JSON.parse(row.draft) as unknown,
  published: row.published === null ? null : JSON.parse(row.published) as unknown
});

adminCmsRouter.get("/entries", async (request, response) => {
  const { kind, q, page } = entryListInput.parse(request.query);
  const where = { kind, title: q ? { contains: q } : undefined };
  const [rows, total] = await Promise.all([
    prisma.cmsEntry.findMany({
      where, orderBy: [{ updatedAt: "desc" }, { id: "desc" }], skip: (page - 1) * 30, take: 30,
      select: { id: true, title: true, slug: true, version: true, publishedSlug: true, publishedAt: true, archivedAt: true, updatedAt: true }
    }),
    prisma.cmsEntry.count({ where })
  ]);
  response.json({ data: rows, pagination: { page, pageSize: 30, total } });
});

adminCmsRouter.get("/template-options", async (_request, response) => {
  response.json({ data: await prisma.cmsEntry.findMany({
    where: { kind: "Template", archivedAt: null }, orderBy: { title: "asc" }, take: 100,
    select: { id: true, title: true }
  }) });
});

adminCmsRouter.get("/entries/:id", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const row = await prisma.cmsEntry.findUnique({ where: { id }, include: { revisions: { orderBy: { version: "desc" }, take: 25 } } });
  if (!row) throw new HttpError(404, "Content entry not found.", "NOT_FOUND");
  response.json({ data: dto(row) });
});

adminCmsRouter.post("/entries", async (request, response) => {
  const { kind, content } = z.strictObject({ kind: cmsKind, content: z.unknown() }).parse(request.body);
  const draft = readContent(kind, content);
  const row = await prisma.$transaction(async (tx) => {
    await lockCms(tx);
    return saveDraft(tx, kind, draft, request.auth!.userId);
  }, transactionOptions);
  response.status(201).json({ data: dto(row) });
});

adminCmsRouter.post("/entries/:id/copy", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { slug, title, createPost } = z.strictObject({
    slug: cmsSlug, title: z.string().trim().min(1).max(160), createPost: z.boolean().default(false)
  }).parse(request.body);
  const row = await prisma.$transaction(async (tx) => {
    await lockCms(tx);
    const source = await tx.cmsEntry.findUnique({ where: { id } });
    if (!source || source.archivedAt) throw new HttpError(404, "Active content entry not found.", "NOT_FOUND");
    if (createPost && source.kind !== "Template") throw new HttpError(422, "Choose an active post template.", "NOT_A_TEMPLATE");
    const kind = createPost ? "Post" : cmsKind.parse(source.kind);
    const copy = readContent(kind, { ...JSON.parse(source.draft), slug, title, ...(kind === "Slide" ? { isActive: false } : { showInNav: false }) });
    return saveDraft(tx, kind, copy, request.auth!.userId);
  }, transactionOptions);
  response.status(201).json({ data: dto(row) });
});

adminCmsRouter.put("/entries/:id", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { content, version } = z.strictObject({ content: z.unknown(), version: z.number().int().positive() }).parse(request.body);
  const row = await prisma.$transaction(async (tx) => {
    await lockCms(tx);
    const current = await tx.cmsEntry.findUnique({ where: { id } });
    if (!current || current.archivedAt) throw new HttpError(404, "Active content entry not found.", "NOT_FOUND");
    if (current.version !== version) throw new HttpError(409, "This entry changed. Reopen it before editing.", "STALE_CONTENT");
    return saveDraft(tx, cmsKind.parse(current.kind), readContent(cmsKind.parse(current.kind), content), request.auth!.userId, current);
  }, transactionOptions);
  response.json({ data: dto(row) });
});

adminCmsRouter.post("/entries/:id/publication", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { action, version } = z.strictObject({
    action: z.enum(["Publish", "Unpublish", "Archive", "Restore"]), version: z.number().int().positive()
  }).parse(request.body);
  const actor = request.auth!.userId;
  const row = await prisma.$transaction(async (tx) => {
    await lockCms(tx);
    const current = await tx.cmsEntry.findUnique({ where: { id } });
    if (!current) throw new HttpError(404, "Content entry not found.", "NOT_FOUND");
    if (current.version !== version) throw new HttpError(409, "This entry changed. Reopen it before continuing.", "STALE_CONTENT");
    if (Boolean(current.archivedAt) !== (action === "Restore")) {
      throw new HttpError(409, "This action is unavailable for the current entry status.", "INVALID_PUBLICATION_ACTION");
    }
    const kind = cmsKind.parse(current.kind);
    const content = readContent(kind, JSON.parse(current.draft));
    let mediaIds: string[] = [];
    if (action === "Publish") {
      if (kind === "Template") throw new HttpError(422, "Create a post from the template to publish it.", "TEMPLATE_PRIVATE");
      if ("blocks" in content && content.blocks.some(({ type }) => type === "ImagePlaceholder")) {
        throw new HttpError(422, "Replace image placeholders before publishing.", "UNFILLED_PLACEHOLDER");
      }
      const requestedMedia = await checkMedia(tx, content, true);
      if ("blocks" in content || content.isActive) mediaIds = requestedMedia;
      if (kind === "Page" || kind === "Post") {
        const path = cmsPath(kind, content.slug);
        const old = await tx.cmsRoute.findUnique({ where: { path } });
        if (old && old.entryId !== id) throw new HttpError(409, "This address already belongs to another entry or redirect.", "SLUG_IN_USE");
        if (!old) await tx.cmsRoute.create({ data: { path, entryId: id } });
      }
    }
    if (action === "Archive") await syncReferences(tx, id, "Draft", []);
    if (action === "Restore") await syncReferences(tx, id, "Draft", await checkMedia(tx, content));
    await syncReferences(tx, id, "Published", mediaIds);
    const next = await tx.cmsEntry.update({ where: { id }, data: {
      editedBy: actor, version: { increment: 1 },
      archivedAt: action === "Archive" ? new Date() : null,
      published: action === "Publish" ? current.draft : null,
      publishedSlug: action === "Publish" ? current.slug : null,
      publishedAt: action === "Publish" ? new Date() : null
    } });
    await history(tx, next, action);
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "Cms" + action, entityType: "CmsEntry", entityId: id, ip: request.ip }) });
    return next;
  }, transactionOptions);
  response.json({ data: dto(row) });
});

adminCmsRouter.get("/hero-settings", async (_request, response) => {
  const settings = await prisma.heroSettings.findUnique({ where: { id: 1 } });
  response.json({ data: settings ? { ...settings, transition: normalizeTransition(settings.transition) } : defaultHeroSettings });
});

adminCmsRouter.put("/hero-settings", async (request, response) => {
  const values = heroSettingsInput.parse(request.body);
  const data = await prisma.$transaction(async (tx) => {
    const result = await tx.heroSettings.upsert({ where: { id: 1 }, create: { id: 1, ...values }, update: values });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "HeroSettingsChanged", entityType: "HeroSettings", entityId: "1", ip: request.ip }) });
    return result;
  });
  response.json({ data });
});

adminCmsRouter.get("/feedback", async (_request, response) => {
  response.json({ data: await prisma.testimonial.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }], take: 100 }) });
});

const feedbackInput = z.strictObject({
  displayName: z.string().trim().min(2).max(120), quote: z.string().trim().min(10).max(1000),
  customerType: z.string().trim().max(80).nullable(), rating: z.number().int().min(1).max(5).nullable(),
  jobTitle: z.string().trim().max(120).nullable().default(null),
  companyName: z.string().trim().max(160).nullable().default(null),
  portraitId: z.uuid().nullable().default(null),
  sortOrder: z.number().int().min(0).max(9999), isSample: z.boolean(), isPublished: z.boolean(),
  permission: z.boolean().default(false)
}).refine(({ isSample, rating }) => !isSample || rating === null, { path: ["rating"], message: "Sample feedback cannot include a rating." });

async function validatePortrait(tx: import("@prisma/client").Prisma.TransactionClient, id: string | null, sample: boolean) {
  if (!id) return;
  const asset = await tx.cmsMedia.findFirst({
    where: { id, isArchived: false, objectPath: { not: null }, mimeType: "image/webp" },
    select: { objectPath: true }
  });
  if (!asset || (!sample && asset.objectPath?.startsWith("bundled/"))) {
    throw new HttpError(422, "Choose an active image. Generated sample portraits are available for illustrative feedback.", "INVALID_PORTRAIT");
  }
}

adminCmsRouter.post("/feedback", async (request, response) => {
  const { permission, ...fields } = feedbackInput.parse(request.body);
  if (fields.isPublished && !fields.isSample && !permission) throw new HttpError(422, "Confirm permission before publishing customer feedback.", "PERMISSION_REQUIRED");
  const data = await prisma.$transaction(async (tx) => {
    await lockCms(tx);
    await validatePortrait(tx, fields.portraitId, fields.isSample);
    const row = await tx.testimonial.create({ data: {
      ...fields, source: fields.isSample ? "Sample" : "Direct", editedBy: request.auth!.userId,
      approvedAt: fields.isPublished ? new Date() : null
    } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "FeedbackCreated", entityType: "Testimonial", entityId: row.id, ip: request.ip }) });
    return row;
  }, transactionOptions);
  response.status(201).json({ data });
});

adminCmsRouter.put("/feedback/:id", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { permission, ...fields } = feedbackInput.parse(request.body);
  const data = await prisma.$transaction(async (tx) => {
    await lockCms(tx);
    const prior = await tx.testimonial.findUnique({ where: { id } });
    if (!prior) throw new HttpError(404, "Feedback not found.", "NOT_FOUND");
    await validatePortrait(tx, fields.portraitId, fields.isSample);
    const sameApproved = prior.isPublished && !prior.isSample && prior.approvedAt && prior.displayName === fields.displayName &&
      prior.quote === fields.quote && prior.customerType === fields.customerType && prior.rating === fields.rating &&
      prior.companyName === fields.companyName && prior.jobTitle === fields.jobTitle && prior.portraitId === fields.portraitId;
    if (fields.isPublished && !fields.isSample && !permission && !sameApproved) {
      throw new HttpError(422, "Confirm permission before publishing customer feedback.", "PERMISSION_REQUIRED");
    }
    const row = await tx.testimonial.update({ where: { id }, data: {
      ...fields, source: fields.isSample ? "Sample" : "Direct", editedBy: request.auth!.userId,
      approvedAt: fields.isPublished ? prior.approvedAt ?? new Date() : null
    } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "FeedbackChanged", entityType: "Testimonial", entityId: row.id, ip: request.ip }) });
    return row;
  }, transactionOptions);
  response.json({ data });
});

adminCmsRouter.get("/entries/:id/preview", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const row = await prisma.cmsEntry.findUnique({ where: { id } });
  if (!row) throw new HttpError(404, "Content entry not found.", "NOT_FOUND");
  const draft = row.kind === "Slide"
    ? readContent("Slide", JSON.parse(row.draft)) : structuredContent.parse(JSON.parse(row.draft));
  response.json({ data: { kind: row.kind, draft } });
});
