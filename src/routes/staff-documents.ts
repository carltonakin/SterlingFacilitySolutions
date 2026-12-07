import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { env } from "../config/env.js";
import { auditData } from "../lib/audit.js";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { documentKinds, lockStaffOnboarding, matchesDocumentHeader, staffDocumentSummary, updateOnboardingProgress } from "../services/onboarding-service.js";
import { privateSupabase } from "../services/supabase-service.js";

export const staffDocumentsRouter = Router();
export const adminStaffDocumentsRouter = Router();
const maxUpload = Math.min(env.UPLOAD_SIZE_LIMIT, 10_485_760);
const privateBucket = () => privateSupabase().storage.from(env.SUPABASE_STORAGE_BUCKET);
const uploadLimiter = rateLimit({ limit: 20, windowMs: 15 * 60_000, standardHeaders: "draft-8", legacyHeaders: false });
const uploadRequest = z.strictObject({
  uploadId: z.uuid(), documentType: z.enum(documentKinds),
  mimeType: z.enum(["application/pdf", "image/jpeg", "image/png"]),
  sizeBytes: z.number().int().min(8).max(maxUpload)
});

async function ownOnboardingProfile(userId: string) {
  const profile = await prisma.staffProfile.findUnique({ where: { userId }, select: { id: true, approvalStatus: true } });
  if (!profile || !["Pending", "Approved"].includes(profile.approvalStatus)) {
    throw new HttpError(403, "Staff onboarding is unavailable for this account.", "ONBOARDING_UNAVAILABLE");
  }
  return profile;
}

staffDocumentsRouter.get("/", async (request, response) => {
  const staff = await ownOnboardingProfile(request.auth!.userId);
  const data = await prisma.staffDocument.findMany({ where: { staffId: staff.id }, select: staffDocumentSummary, orderBy: { createdAt: "desc" }, take: 100 });
  response.json({ data });
});

staffDocumentsRouter.post("/upload", uploadLimiter, async (request, response) => {
  const staff = await ownOnboardingProfile(request.auth!.userId);
  const input = uploadRequest.parse(request.body);
  const bucket = privateBucket();
  const extension = input.mimeType === "application/pdf" ? "pdf" : input.mimeType === "image/png" ? "png" : "jpg";
  const storagePath = `onboarding/${staff.id}/${input.uploadId}.${extension}`;
  const row = await prisma.$transaction(async (tx) => {
    await lockStaffOnboarding(tx, staff.id);
    const existing = await tx.staffDocument.findUnique({ where: { id: input.uploadId } });
    if (existing) {
      if (existing.staffId !== staff.id || existing.documentType !== input.documentType || existing.mimeType !== input.mimeType || existing.sizeBytes !== input.sizeBytes) {
        throw new HttpError(409, "This upload identifier is already in use.", "UPLOAD_CONFLICT");
      }
      return existing;
    }
    const pending = await tx.staffDocument.count({ where: { staffId: staff.id, status: "PendingUpload", createdAt: { gte: new Date(Date.now() - 7_200_000) } } });
    if (pending >= 8) throw new HttpError(429, "Finish existing document uploads first.", "TOO_MANY_UPLOADS");
    return tx.staffDocument.create({ data: {
      id: input.uploadId, staffId: staff.id, documentType: input.documentType, storagePath,
      mimeType: input.mimeType, sizeBytes: input.sizeBytes, status: "PendingUpload"
    } });
  });
  if (row.status !== "PendingUpload") {
    response.json({ data: { id: row.id, status: row.status } });
    return;
  }
  const { data, error } = await bucket.createSignedUploadUrl(row.storagePath);
  if (error || !data) throw new HttpError(502, "Could not authorize the document upload.", "STORAGE_PROVIDER_ERROR");
  response.status(201).json({ data: { id: row.id, status: row.status, signedUrl: data.signedUrl } });
});

staffDocumentsRouter.post("/:id/complete", uploadLimiter, async (request, response) => {
  const staff = await ownOnboardingProfile(request.auth!.userId);
  const id = z.uuid().parse(request.params.id);
  const row = await prisma.staffDocument.findFirst({ where: { id, staffId: staff.id } });
  if (!row) throw new HttpError(404, "Document not found.", "NOT_FOUND");
  if (row.status === "PendingUpload") {
    const bucket = privateBucket();
    const result = await bucket.info(row.storagePath);
    if (result.error || !result.data) throw new HttpError(409, "Finish the private upload first.", "UPLOAD_MISSING");
    if (!row.mimeType || !row.sizeBytes || result.data.size !== row.sizeBytes || result.data.contentType !== row.mimeType) {
      throw new HttpError(422, "The file did not match its expected type or size.", "UPLOAD_MISMATCH");
    }
    const file = await bucket.download(row.storagePath);
    if (file.error || !file.data) throw new HttpError(502, "The upload could not be validated. Try again.", "STORAGE_PROVIDER_ERROR");
    if (!matchesDocumentHeader(new Uint8Array(await file.data.slice(0, 8).arrayBuffer()), row.mimeType)) {
      throw new HttpError(422, "The uploaded file format is invalid.", "UPLOAD_MISMATCH");
    }
    await prisma.staffDocument.updateMany({ where: { id, staffId: staff.id, status: "PendingUpload" }, data: { status: "PendingReview" } });
  }
  response.json({ data: await prisma.staffDocument.findUniqueOrThrow({ where: { id }, select: staffDocumentSummary }) });
});

adminStaffDocumentsRouter.get("/:staffId/documents", async (request, response) => {
  const staffId = z.uuid().parse(request.params.staffId);
  const data = await prisma.staffDocument.findMany({
    where: { staffId, status: { not: "PendingUpload" } }, select: staffDocumentSummary, orderBy: { createdAt: "desc" }, take: 100
  });
  response.json({ data });
});

adminStaffDocumentsRouter.get("/:staffId/documents/:id/download", async (request, response) => {
  const staffId = z.uuid().parse(request.params.staffId);
  const id = z.uuid().parse(request.params.id);
  const row = await prisma.staffDocument.findFirst({ where: { staffId, id, status: { not: "PendingUpload" } } });
  if (!row) throw new HttpError(404, "Document not found.", "NOT_FOUND");
  await prisma.auditLog.create({ data: auditData({
    actorUserId: request.auth!.userId, action: "StaffDocumentAccessed", entityType: "StaffDocument", entityId: id, ip: request.ip
  }) });
  const { data, error } = await privateBucket().createSignedUrl(row.storagePath, 60, { download: true });
  if (error || !data) throw new HttpError(502, "The document is unavailable.", "STORAGE_PROVIDER_ERROR");
  response.json({ data: { url: data.signedUrl } });
});

adminStaffDocumentsRouter.post("/:staffId/documents/:id/review", async (request, response) => {
  const staffId = z.uuid().parse(request.params.staffId);
  const id = z.uuid().parse(request.params.id);
  const { status, reviewNotes } = z.strictObject({
    status: z.enum(["Approved", "Rejected"]), reviewNotes: z.string().trim().min(3).max(500).optional()
  }).refine(({ status, reviewNotes }) => status !== "Rejected" || reviewNotes != null, { message: "Enter a reason for rejecting a document." }).parse(request.body);
  const actorUserId = request.auth!.userId;
  const data = await prisma.$transaction(async (tx) => {
    await lockStaffOnboarding(tx, staffId);
    const row = await tx.staffDocument.findFirst({ where: { id, staffId, status: "PendingReview" } });
    if (!row) throw new HttpError(404, "Pending document not found.", "NOT_FOUND");
    const reviewedAt = new Date();
    const updated = await tx.staffDocument.update({ where: { id }, data: { status, reviewedAt, reviewedBy: actorUserId, reviewNotes }, select: staffDocumentSummary });
    const task = await tx.onboardingTask.findUnique({ where: { code: row.documentType } });
    if (status === "Approved" && task) {
      await tx.staffOnboardingProgress.upsert({
        where: { staffId_taskId: { staffId, taskId: task.id } }, update: { status: "Completed", completedAt: reviewedAt, reviewedBy: actorUserId },
        create: { staffId, taskId: task.id, status: "Completed", completedAt: reviewedAt, reviewedBy: actorUserId }
      });
      await updateOnboardingProgress(tx, staffId);
    }
    await tx.auditLog.create({ data: auditData({ actorUserId, action: "StaffDocumentReviewed", entityType: "StaffDocument", entityId: id, changes: { status }, ip: request.ip }) });
    return updated;
  });
  response.json({ data });
});
