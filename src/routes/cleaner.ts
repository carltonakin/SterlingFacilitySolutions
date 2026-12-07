import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { authenticate, requireRole } from "../middleware/auth.js";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http-error.js";
import { assertTransition } from "../domain/state-machines.js";
import { validateClockLocation } from "../domain/geofence.js";
import { env, integrations } from "../config/env.js";
import { auditData } from "../lib/audit.js";
import { privateSupabase } from "../services/supabase-service.js";
import { lockStaffOnboarding, updateOnboardingProgress } from "../services/onboarding-service.js";
import { staffDocumentsRouter } from "./staff-documents.js";
import { staffAgreementsRouter } from "./staff-agreements.js";
import { insideJobWindow, locationSharingAllowed } from "../services/location-service.js";
import { lockSchedule, scheduleTransaction } from "../services/scheduling-service.js";

export const cleanerRouter = Router();
cleanerRouter.use(authenticate);
cleanerRouter.use(["/roster", "/jobs", "/time-clock"], requireRole("Cleaner", "Admin"));
cleanerRouter.use("/onboarding/documents", staffDocumentsRouter);
cleanerRouter.use("/onboarding/agreements", staffAgreementsRouter);

async function staffForUser(userId: string, db: Prisma.TransactionClient = prisma) {
  const staff = await db.staffProfile.findUnique({ where: { userId } });
  if (!staff || staff.approvalStatus !== "Approved") throw new HttpError(403, "An approved staff profile is required.", "STAFF_NOT_APPROVED");
  return staff;
}

async function assignedJob(staffId: string, jobId: string, db: Prisma.TransactionClient = prisma) {
  const assignment = await db.jobAssignment.findUnique({ where: { jobId_staffId: { jobId, staffId } } });
  if (assignment?.status !== "Assigned") throw new HttpError(404, "Assigned job not found.", "NOT_FOUND");
  const job = await db.job.findUnique({ where: { id: jobId } });
  if (!job) throw new HttpError(404, "Job not found.", "NOT_FOUND");
  return job;
}

cleanerRouter.get("/roster", async (request, response) => {
  const query = z.object({ date: z.iso.date().optional() }).parse(request.query);
  const date = new Intl.DateTimeFormat("sv-SE", { timeZone: env.BUSINESS_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit" });
  const day = query.date ?? date.format(new Date());
  const midnightUtc = Date.parse(`${day}T00:00:00Z`);
  const start = new Date(midnightUtc - 86_400_000);
  const end = new Date(midnightUtc + 2 * 86_400_000);
  const staff = await staffForUser(request.auth!.userId);
  const assignments = await prisma.jobAssignment.findMany({ where: { staffId: staff.id, status: "Assigned" }, select: { jobId: true } });
  const nearbyJobs = await prisma.job.findMany({ where: { id: { in: assignments.map((row) => row.jobId) }, status: { not: "Cancelled" }, scheduledStart: { gte: start, lt: end } }, orderBy: { scheduledStart: "asc" } });
  const jobs = nearbyJobs.filter(({ scheduledStart }) => date.format(scheduledStart) === day);
  const properties = await prisma.property.findMany({ where: { id: { in: jobs.map((job) => job.propertyId) } }, select: { id: true, label: true, address1: true, city: true, region: true, postalCode: true, latitude: true, longitude: true } });
  response.json({ data: { staff, jobs, properties, mapLinksEnabled: env.MAPS_LINKS_ENABLED, day, timezone: env.BUSINESS_TIMEZONE } });
});

cleanerRouter.get("/jobs/:id", async (request, response) => {
  const staff = await staffForUser(request.auth!.userId);
  const job = await assignedJob(staff.id, request.params.id);
  const [property, checklists, media, booking] = await Promise.all([
    prisma.property.findUnique({ where: { id: job.propertyId } }),
    prisma.jobChecklist.findMany({ where: { jobId: job.id } }),
    prisma.jobMedia.findMany({ where: { jobId: job.id }, orderBy: { createdAt: "desc" } }),
    job.bookingId ? prisma.booking.findUnique({ where: { id: job.bookingId }, select: { notes: true } }) : null
  ]);
  const items = await prisma.jobChecklistItem.findMany({ where: { checklistId: { in: checklists.map(({ id }) => id) } }, orderBy: { sortOrder: "asc" } });
  const propertyVisible = ["Completed", "Cancelled"].includes(job.status) && property
    ? { ...property, accessNotes: null, petNotes: null } : property;
  response.json({ data: {
    job, property: propertyVisible, checklists, items, specialRequests: booking?.notes ?? null,
    locationSharingAvailable: locationSharingAllowed(job, new Date()),
    media: media.map(({ sizeBytes, storagePath: _storagePath, ...row }) => ({ ...row, sizeBytes: Number(sizeBytes) }))
  } });
});

cleanerRouter.post("/jobs/:id/location", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { latitude, longitude, accuracyMeters } = z.strictObject({
    consent: z.literal(true), latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180), accuracyMeters: z.number().positive().max(1000)
  }).parse(request.body);
  const data = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const staff = await staffForUser(request.auth!.userId, tx);
    const job = await assignedJob(staff.id, id, tx);
    const observedAt = new Date();
    if (!locationSharingAllowed(job, observedAt)) {
      throw new HttpError(403, "Location sharing is available only during active assigned work.", "LOCATION_UNAVAILABLE");
    }
    const existing = await tx.jobLocation.findUnique({ where: { jobId_staffId: { jobId: id, staffId: staff.id } } });
    if (existing && observedAt.getTime() - existing.observedAt.getTime() < 10_000) {
      throw new HttpError(429, "Wait ten seconds before sharing another update.", "LOCATION_THROTTLED");
    }
    const point = { latitude, longitude, accuracyMeters, observedAt };
    await tx.jobLocation.upsert({
      where: { jobId_staffId: { jobId: id, staffId: staff.id } }, update: point, create: { jobId: id, staffId: staff.id, ...point }
    });
    await tx.realtimeOutbox.create({ data: {
      eventType: "JobLocationUpdated", aggregateType: "Job", aggregateId: id, channel: "private:admin:dispatch", payload: "{}"
    } });
    return { observedAt };
  }, scheduleTransaction);
  response.json({ data });
});

cleanerRouter.post("/jobs/:id/checklist/:itemId", async (request, response) => {
  const jobId = z.uuid().parse(request.params.id);
  const itemId = z.uuid().parse(request.params.itemId);
  const { complete, notes } = z.object({ complete: z.boolean(), notes: z.string().trim().max(1000).optional() }).parse(request.body);
  const result = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const staff = await staffForUser(request.auth!.userId, tx);
    const job = await assignedJob(staff.id, jobId, tx);
    if (job.status !== "In Progress") throw new HttpError(409, "Start work before updating the checklist.", "CHECKLIST_CLOSED");
    const item = await tx.jobChecklistItem.findUnique({ where: { id: itemId } });
    if (!item || !await tx.jobChecklist.findFirst({ where: { id: item.checklistId, jobId: job.id } })) {
      throw new HttpError(404, "Checklist item not found.", "NOT_FOUND");
    }
    const data = await tx.jobChecklistItem.update({ where: { id: itemId }, data: {
      notes, completedAt: complete ? new Date() : null, completedBy: complete ? request.auth!.userId : null
    } });
    const incomplete = await tx.jobChecklistItem.count({ where: { checklistId: item.checklistId, completedAt: null } });
    await tx.jobChecklist.update({ where: { id: item.checklistId }, data: {
      completedAt: incomplete ? null : new Date(), completedBy: incomplete ? null : request.auth!.userId
    } });
    return data;
  }, scheduleTransaction);
  response.json({ data: result });
});

cleanerRouter.post("/jobs/:id/status", async (request, response) => {
  const { status } = z.object({ status: z.enum(["En Route", "Arrived", "In Progress", "Completed"]) }).parse(request.body);
  const jobId = z.uuid().parse(request.params.id);
  const updated = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const staff = await staffForUser(request.auth!.userId, tx);
    const job = await assignedJob(staff.id, jobId, tx);
    if (job.status === status) return job;
    assertTransition("job", job.status, status);
    const checklists = status === "Completed" ? await tx.jobChecklist.findMany({ where: { jobId: job.id } }) : [];
    if (checklists.some(({ completedAt }) => !completedAt)) throw new HttpError(409, "Complete all checklist items before finishing this job.", "CHECKLIST_INCOMPLETE");
    const summary = status === "Completed" ? `Service completed. ${checklists.length} checklist(s) completed.` : undefined;
    const changed = await tx.job.updateMany({
      where: { id: job.id, status: job.status }, data: { status, statusUpdatedAt: new Date(), serviceSummary: summary }
    });
    if (!changed.count) throw new HttpError(409, "Job status changed. Refresh and try again.", "JOB_UPDATED");
    const row = await tx.job.findUniqueOrThrow({ where: { id: job.id } });
    if (status === "Completed" && job.bookingId) {
      await tx.booking.updateMany({ where: { id: job.bookingId, serviceId: { not: null }, status: "Confirmed" }, data: { status: "Completed" } });
    }
    await tx.jobStatusHistory.create({ data: { jobId: job.id, fromStatus: job.status, toStatus: status, changedBy: request.auth!.userId } });
    await tx.realtimeOutbox.createMany({ data: [
      { eventType: "CleanerJobStatus", aggregateType: "Job", aggregateId: job.id, channel: "private:admin:dispatch", payload: JSON.stringify({ jobId: job.id, staffId: staff.id, status }) },
      { eventType: "JobStatus", aggregateType: "Job", aggregateId: job.id, channel: `private:job:${job.id}`, payload: JSON.stringify({ status, updatedAt: row.statusUpdatedAt }) }
    ] });
    return row;
  }, scheduleTransaction);
  response.json({ data: updated });
});

cleanerRouter.post("/time-clock", async (request, response) => {
  const input = z.object({
    idempotencyKey: z.string().trim().min(12).max(100),
    jobId: z.uuid(),
    eventType: z.enum(["ClockIn", "ClockOut"]),
    locationConsent: z.boolean().default(false),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    accuracyMeters: z.number().positive().max(10_000).optional(),
    exceptionReason: z.string().trim().max(1000).optional()
  }).parse(request.body);
  const staff = await staffForUser(request.auth!.userId);
  const job = await assignedJob(staff.id, input.jobId);
  const duplicate = await prisma.timeEntry.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (duplicate) {
    if (duplicate.staffId !== staff.id || duplicate.jobId !== job.id || duplicate.eventType !== input.eventType) {
      throw new HttpError(409, "The clock key is already in use.", "CLOCK_KEY_CONFLICT");
    }
    response.json({ data: duplicate, idempotentReplay: true });
    return;
  }
  const occurredAt = new Date();
  if (!["Assigned", "En Route", "Arrived", "In Progress"].includes(job.status) || !insideJobWindow(job, occurredAt)) {
    throw new HttpError(403, "The clock is available only around your assigned appointment.", "CLOCK_UNAVAILABLE");
  }
  const { locationConsent, latitude, longitude, accuracyMeters, ...event } = input;
  if ([latitude, longitude, accuracyMeters].some((value) => value !== undefined) && !locationConsent) {
    throw new HttpError(422, "Confirm permission before submitting your location.", "LOCATION_CONSENT_REQUIRED");
  }
  const property = await prisma.property.findUnique({ where: { id: job.propertyId } });
  if (!property) throw new HttpError(404, "Job property not found.", "NOT_FOUND");
  const location = validateClockLocation({
    latitude: input.latitude,
    longitude: input.longitude,
    accuracyMeters: input.accuracyMeters,
    propertyLatitude: property.latitude == null ? undefined : Number(property.latitude),
    propertyLongitude: property.longitude == null ? undefined : Number(property.longitude),
    radiusMeters: property.geofenceMeters || env.GEOFENCE_RADIUS_METERS
  });
  if (location.validation !== "Valid" && !input.exceptionReason) {
    throw new HttpError(422, `Clock event requires a supervisor exception: ${location.validation}.`, "CLOCK_EXCEPTION_REQUIRED", { validation: location.validation, distanceMeters: location.distance });
  }
  try {
    const entry = await prisma.$transaction(async (tx) => {
    if (event.eventType === "ClockOut") {
      const clockIn = await tx.timeEntry.findUnique({ where: { jobId_staffId_eventType: { jobId: job.id, staffId: staff.id, eventType: "ClockIn" } } });
      if (!clockIn) throw new HttpError(409, "Clock in before clocking out.", "CLOCK_IN_REQUIRED");
    }
    const row = await tx.timeEntry.create({ data: {
      ...event, occurredAt, latitude, longitude, accuracyMeters,
      staffId: staff.id,
      validation: location.validation,
      distanceMeters: location.distance
    } });
    await tx.realtimeOutbox.create({ data: { eventType: input.eventType, aggregateType: "Job", aggregateId: job.id, channel: "private:admin:dispatch", payload: JSON.stringify({ jobId: job.id, staffId: staff.id, validation: location.validation, occurredAt }) } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: input.eventType, entityType: "TimeEntry", entityId: row.id, changes: { validation: location.validation, distance: location.distance }, ip: request.ip }) });
    return row;
  });
    response.status(201).json({ data: entry, requiresSupervisorReview: location.validation !== "Valid" });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new HttpError(409, "This clock event already exists.", "CLOCK_DUPLICATE");
    }
    throw error;
  }
});

cleanerRouter.post("/jobs/:id/media-upload", async (request, response) => {
  const input = z.object({ uploadId: z.uuid(), fileName: z.string().trim().min(1).max(180), mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]), sizeBytes: z.coerce.number().int().positive().max(env.UPLOAD_SIZE_LIMIT), mediaType: z.enum(["Before", "After", "Issue"]) }).parse(request.body);
  const staff = await staffForUser(request.auth!.userId);
  const job = await assignedJob(staff.id, request.params.id);
  if (!integrations.supabase || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) throw new HttpError(503, "Private media storage is not configured.", "STORAGE_UNAVAILABLE");
  const safeName = input.fileName.replace(/[^A-Za-z0-9._-]/g, "_");
  const path = `jobs/${job.id}/${staff.id}/${input.uploadId}-${safeName}`;
  const media = await prisma.jobMedia.upsert({
    where: { id: input.uploadId }, update: {},
    create: { id: input.uploadId, jobId: job.id, staffId: staff.id, mediaType: input.mediaType, storagePath: path, mimeType: input.mimeType, sizeBytes: BigInt(input.sizeBytes) }
  });
  if (media.staffId !== staff.id || media.jobId !== job.id || media.storagePath !== path || media.mimeType !== input.mimeType || media.sizeBytes !== BigInt(input.sizeBytes)) {
    throw new HttpError(409, "This upload identifier is already in use.", "UPLOAD_CONFLICT");
  }
  if (media.status !== "PendingUpload") {
    response.json({ data: { mediaId: media.id, status: media.status } });
    return;
  }
  const { data, error } = await privateSupabase().storage.from(env.SUPABASE_STORAGE_BUCKET).createSignedUploadUrl(path);
  if (error) throw new HttpError(502, "Could not authorize the private upload.", "STORAGE_PROVIDER_ERROR");
  response.status(201).json({ data: { mediaId: media.id, path: data.path, token: data.token, signedUrl: data.signedUrl } });
});

cleanerRouter.post("/jobs/:id/media/:mediaId/complete", async (request, response) => {
  const staff = await staffForUser(request.auth!.userId);
  const job = await assignedJob(staff.id, z.uuid().parse(request.params.id));
  const id = z.uuid().parse(request.params.mediaId);
  const media = await prisma.jobMedia.findFirst({ where: { id, jobId: job.id, staffId: staff.id } });
  if (!media) throw new HttpError(404, "Upload not found.", "NOT_FOUND");
  if (media.status === "PendingUpload") {
    const { data, error } = await privateSupabase().storage.from(env.SUPABASE_STORAGE_BUCKET).info(media.storagePath);
    if (error || !data) throw new HttpError(409, "Finish the private upload first.", "UPLOAD_MISSING");
    if (data.size !== Number(media.sizeBytes) || data.contentType !== media.mimeType) {
      throw new HttpError(422, "The uploaded file did not match the submitted file type and size.", "UPLOAD_MISMATCH");
    }
    await prisma.jobMedia.updateMany({ where: { id, status: "PendingUpload" }, data: { status: "PendingReview" } });
  }
  const updated = await prisma.jobMedia.findUniqueOrThrow({ where: { id }, select: { id: true, status: true } });
  response.json({ data: updated });
});

cleanerRouter.get("/onboarding", async (request, response) => {
  const staff = await prisma.staffProfile.findUnique({ where: { userId: request.auth!.userId } });
  if (!staff) throw new HttpError(404, "Staff profile not found.", "NOT_FOUND");
  const [tasks, progress] = await Promise.all([prisma.onboardingTask.findMany({ orderBy: { sortOrder: "asc" } }), prisma.staffOnboardingProgress.findMany({ where: { staffId: staff.id } })]);
  response.json({ data: { staff, tasks, progress } });
});

cleanerRouter.post("/onboarding/:taskId/complete", async (request, response) => {
  const staff = await prisma.staffProfile.findUnique({ where: { userId: request.auth!.userId } });
  if (!staff) throw new HttpError(404, "Staff profile not found.", "NOT_FOUND");
  const task = await prisma.onboardingTask.findUnique({ where: { id: request.params.taskId } });
  if (!task) throw new HttpError(404, "Onboarding task not found.", "NOT_FOUND");
  if (!["SOP_ACK", "SAFETY_VIDEO"].includes(task.code)) throw new HttpError(403, "An administrator must verify this task.", "REVIEW_REQUIRED");
  if (!task.resourceUrl) throw new HttpError(409, "The training resource has not been assigned.", "TRAINING_NOT_CONFIGURED");
  const progress = await prisma.$transaction(async (tx) => {
    await lockStaffOnboarding(tx, staff.id);
    const eligible = await tx.staffProfile.findFirst({ where: { id: staff.id, approvalStatus: { in: ["Pending", "Approved"] } }, select: { id: true } });
    if (!eligible) throw new HttpError(403, "Staff onboarding is unavailable for this account.", "ONBOARDING_UNAVAILABLE");
    const result = await tx.staffOnboardingProgress.upsert({ where: { staffId_taskId: { staffId: staff.id, taskId: task.id } }, update: { status: "Completed", completedAt: new Date() }, create: { staffId: staff.id, taskId: task.id, status: "Completed", completedAt: new Date() } });
    await updateOnboardingProgress(tx, staff.id);
    return result;
  });
  response.json({ data: progress });
});
