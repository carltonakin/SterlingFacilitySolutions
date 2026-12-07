import { Router } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { auditData, hashIp } from "../lib/audit.js";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { createReference } from "../lib/reference.js";
import { signerConsent, storeExecutedContract } from "../services/contract-service.js";
import { lockStaffOnboarding, updateOnboardingProgress } from "../services/onboarding-service.js";
import { privateSupabase } from "../services/supabase-service.js";

export const staffAgreementsRouter = Router();
export const adminStaffAgreementsRouter = Router();
const statusFields = {
  id: true, reference: true, templateVersion: true, status: true, issuedAt: true, signedAt: true
} as const;

async function onboardingStaff(userId: string) {
  const staff = await prisma.staffProfile.findFirst({ where: { userId, approvalStatus: { in: ["Pending", "Approved"] } }, select: { id: true } });
  if (!staff) throw new HttpError(403, "Staff onboarding is unavailable for this account.", "ONBOARDING_UNAVAILABLE");
  return staff;
}

async function agreementFile(path: string, reference: string) {
  const { data, error } = await privateSupabase().storage.from(env.SUPABASE_STORAGE_BUCKET)
    .createSignedUrl(path, 60, { download: `${reference}.pdf` });
  if (error || !data) throw new HttpError(502, "The signed staff agreement is unavailable.", "STORAGE_PROVIDER_ERROR");
  return data.signedUrl;
}

staffAgreementsRouter.get("/", async (request, response) => {
  const staff = await onboardingStaff(request.auth!.userId);
  const rows = await prisma.staffAgreement.findMany({
    where: { staffId: staff.id }, select: { ...statusFields, renderedBody: true }, orderBy: { issuedAt: "desc" }, take: 50
  });
  response.json({ data: rows.map(({ renderedBody, ...row }) => ({ ...row, renderedBody: row.status === "Sent" ? renderedBody : undefined })) });
});

staffAgreementsRouter.post("/:id/sign", async (request, response) => {
  const actor = request.auth!;
  const staff = await onboardingStaff(actor.userId);
  const id = z.uuid().parse(request.params.id);
  const input = z.strictObject({
    signerName: z.string().trim().min(2).max(200), consent: z.literal(true),
    signatureData: z.string().max(350_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/)
  }).parse(request.body);
  const agreement = await prisma.staffAgreement.findFirst({ where: { id, staffId: staff.id } });
  if (!agreement) throw new HttpError(404, "Staff agreement not found.", "NOT_FOUND");
  if (agreement.status === "Signed" && agreement.signerUserId === actor.userId) {
    response.json({ data: { id, signedAt: agreement.signedAt } });
    return;
  }
  if (agreement.status !== "Sent") throw new HttpError(409, "This agreement is closed.", "AGREEMENT_CLOSED");
  const signedAt = new Date();
  const stored = await storeExecutedContract(agreement, input.signatureData, { name: input.signerName, email: actor.email, signedAt }, "staff-agreements");
  const data = await prisma.$transaction(async (tx) => {
    await lockStaffOnboarding(tx, staff.id);
    const changed = await tx.staffAgreement.updateMany({
      where: { id, staffId: staff.id, status: "Sent", documentHash: null }, data: {
        ...stored, status: "Signed", signerUserId: actor.userId, signerName: input.signerName,
        signerEmail: actor.email, signerIpHash: hashIp(request.ip), signedAt, consentText: signerConsent
      }
    });
    if (!changed.count) throw new HttpError(409, "Staff agreement status changed. Refresh and try again.", "AGREEMENT_UPDATED");
    const task = await tx.onboardingTask.findUnique({ where: { code: "AGREEMENT" } });
    if (task) {
      await tx.staffOnboardingProgress.upsert({
        where: { staffId_taskId: { staffId: staff.id, taskId: task.id } },
        update: { status: "Completed", completedAt: signedAt, reviewedBy: null },
        create: { staffId: staff.id, taskId: task.id, status: "Completed", completedAt: signedAt }
      });
      await updateOnboardingProgress(tx, staff.id);
    }
    await tx.auditLog.create({ data: auditData({
      actorUserId: actor.userId, action: "StaffAgreementSigned", entityType: "StaffAgreement", entityId: id, ip: request.ip
    }) });
    return { id, signedAt };
  });
  response.status(201).json({ data });
});

staffAgreementsRouter.get("/:id/document", async (request, response) => {
  const staff = await onboardingStaff(request.auth!.userId);
  const id = z.uuid().parse(request.params.id);
  const row = await prisma.staffAgreement.findFirst({ where: { id, staffId: staff.id, status: "Signed" } });
  if (!row?.executedDocumentPath) throw new HttpError(404, "Signed staff agreement not found.", "NOT_FOUND");
  response.json({ data: { url: await agreementFile(row.executedDocumentPath, row.reference) } });
});

adminStaffAgreementsRouter.get("/onboarding-resources", async (_request, response) => {
  const data = await prisma.onboardingTask.findMany({
    where: { code: { in: ["SOP_ACK", "SAFETY_VIDEO"] } }, orderBy: { sortOrder: "asc" }
  });
  response.json({ data });
});

adminStaffAgreementsRouter.patch("/onboarding-resources/:code", async (request, response) => {
  const code = z.enum(["SOP_ACK", "SAFETY_VIDEO"]).parse(request.params.code);
  const input = z.strictObject({
    resourceUrl: z.url().max(1000).refine((value) => new URL(value).protocol === "https:").nullable(),
    description: z.string().trim().max(1000).nullable()
  }).parse(request.body);
  const data = await prisma.$transaction(async (tx) => {
    const task = await tx.onboardingTask.findUnique({ where: { code } });
    if (!task) throw new HttpError(404, "Onboarding task not found.", "NOT_FOUND");
    const row = await tx.onboardingTask.update({ where: { code }, data: input });
    await tx.auditLog.create({ data: auditData({
      actorUserId: request.auth!.userId, action: "TrainingResourceConfigured", entityType: "OnboardingTask", entityId: task.id, changes: { code }
    }) });
    return row;
  });
  response.json({ data });
});

adminStaffAgreementsRouter.get("/:staffId/agreements", async (request, response) => {
  const staffId = z.uuid().parse(request.params.staffId);
  const data = await prisma.staffAgreement.findMany({
    where: { staffId }, select: statusFields, orderBy: { issuedAt: "desc" }, take: 50
  });
  response.json({ data });
});

adminStaffAgreementsRouter.post("/:staffId/agreements", async (request, response) => {
  const staffId = z.uuid().parse(request.params.staffId);
  const { templateId } = z.strictObject({ templateId: z.uuid() }).parse(request.body);
  const actorUserId = request.auth!.userId;
  const data = await prisma.$transaction(async (tx) => {
    await lockStaffOnboarding(tx, staffId);
    const staff = await tx.staffProfile.findUniqueOrThrow({ where: { id: staffId } });
    if (!["Pending", "Approved"].includes(staff.approvalStatus)) throw new HttpError(409, "Staff onboarding is closed.", "ONBOARDING_UNAVAILABLE");
    const template = await tx.contractTemplate.findFirst({ where: { id: templateId, scope: "Staff", isActive: true } });
    if (!template) throw new HttpError(404, "Active staff agreement template not found.", "NOT_FOUND");
    if (await tx.staffAgreement.findFirst({ where: { staffId, status: "Sent" }, select: { id: true } })) {
      throw new HttpError(409, "A staff agreement is already awaiting signature.", "AGREEMENT_PENDING");
    }
    const [user, profile] = await Promise.all([
      tx.user.findUniqueOrThrow({ where: { id: staff.userId }, select: { email: true } }),
      tx.userProfile.findUnique({ where: { userId: staff.userId }, select: { firstName: true, lastName: true } })
    ]);
    const name = [profile?.firstName, profile?.lastName].filter(Boolean).join(" ") || user.email;
    const agreement = await tx.staffAgreement.create({ data: {
      staffId, templateId, templateVersion: template.version, reference: createReference("SFS-A"),
      renderedBody: template.body.replaceAll("{{staffName}}", () => name), issuedBy: actorUserId
    }, select: statusFields });
    const task = await tx.onboardingTask.findUnique({ where: { code: "AGREEMENT" }, select: { id: true } });
    if (task && staff.approvalStatus === "Pending") {
      await tx.staffOnboardingProgress.updateMany({
        where: { staffId, taskId: task.id }, data: { status: "Pending", completedAt: null, reviewedBy: null }
      });
      await updateOnboardingProgress(tx, staffId);
    }
    await tx.notificationOutbox.create({ data: {
      eventType: "StaffAgreementSent", aggregateType: "StaffAgreement", aggregateId: agreement.id,
      channel: "email", recipient: user.email, payload: JSON.stringify({ reference: agreement.reference })
    } });
    await tx.auditLog.create({ data: auditData({ actorUserId, action: "StaffAgreementIssued", entityType: "StaffAgreement", entityId: agreement.id }) });
    return agreement;
  });
  response.status(201).json({ data });
});

adminStaffAgreementsRouter.get("/:staffId/agreements/:id/document", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const staffId = z.uuid().parse(request.params.staffId);
  const row = await prisma.staffAgreement.findFirst({ where: { id, staffId, status: "Signed" } });
  if (!row?.executedDocumentPath) throw new HttpError(404, "Signed staff agreement not found.", "NOT_FOUND");
  await prisma.auditLog.create({ data: auditData({
    actorUserId: request.auth!.userId, action: "SignedStaffAgreementAccessed", entityType: "StaffAgreement", entityId: id, ip: request.ip
  }) });
  response.json({ data: { url: await agreementFile(row.executedDocumentPath, row.reference) } });
});
