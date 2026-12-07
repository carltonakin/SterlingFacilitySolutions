import type { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { env } from "../config/env.js";
import { assertTransition } from "../domain/state-machines.js";
import { auditData } from "../lib/audit.js";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { availabilitySnapshot, capacityRemaining, lockSchedule, scheduleTransaction } from "../services/scheduling-service.js";
import { locationSharingAllowed } from "../services/location-service.js";

export const adminDispatchRouter = Router();
const activeStatuses = ["Assigned", "En Route", "Arrived", "In Progress"];
const jobStates = ["Scheduled", "Assigned", "En Route", "Arrived", "In Progress", "Completed", "Cancelled"] as const;

async function dispatchSignal(tx: Prisma.TransactionClient, id: string, eventType: string, staffIds: string[] = []) {
  const channels = ["private:admin:dispatch", `private:job:${id}`, ...staffIds.map((staffId) => `private:staff:${staffId}`)];
  await tx.realtimeOutbox.createMany({
    data: [...new Set(channels)].map((channel) => ({ eventType, aggregateType: "Job", aggregateId: id, channel, payload: "{}" }))
  });
}

adminDispatchRouter.get("/dispatch/options", async (_request, response) => {
  const [clients, staff] = await Promise.all([
    prisma.client.findMany({ where: { status: "Active" }, select: { id: true, name: true }, orderBy: { name: "asc" }, take: 500 }),
    prisma.staffProfile.findMany({
      where: { approvalStatus: "Approved" }, select: { id: true, employeeNumber: true, userId: true }, orderBy: { employeeNumber: "asc" }, take: 250
    })
  ]);
  const profiles = await prisma.userProfile.findMany({
    where: { userId: { in: staff.map(({ userId }) => userId) } },
    select: { userId: true, firstName: true, lastName: true }
  });
  const nameForUser = new Map(profiles.map((profile) => [profile.userId, [profile.firstName, profile.lastName].filter(Boolean).join(" ")]));
  response.json({
    data: {
      clients, timezone: env.BUSINESS_TIMEZONE,
      staff: staff.map(({ id, employeeNumber, userId }) => ({ id, employeeNumber, name: nameForUser.get(userId) || employeeNumber }))
    }
  });
});

adminDispatchRouter.get("/jobs", async (request, response) => {
  const query = z.object({
    status: z.enum(jobStates).optional(), clientId: z.uuid().optional(), staffId: z.uuid().optional(),
    from: z.coerce.date().optional(), to: z.coerce.date().optional(),
    page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25)
  }).refine(({ from, to }) => !from || !to || from <= to).parse(request.query);
  const filtered = query.staffId ? await prisma.jobAssignment.findMany({
    where: { staffId: query.staffId, status: "Assigned" }, select: { jobId: true }
  }) : undefined;
  const where: Prisma.JobWhereInput = {
    status: query.status, clientId: query.clientId,
    ...(filtered && { id: { in: filtered.map(({ jobId }) => jobId) } }),
    scheduledStart: { gte: query.from, lte: query.to }
  };
  const [rows, total] = await Promise.all([
    prisma.job.findMany({ where, orderBy: [{ scheduledStart: "asc" }, { id: "asc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    prisma.job.count({ where })
  ]);
  const [clients, assignments] = await Promise.all([
    prisma.client.findMany({ where: { id: { in: rows.map(({ clientId }) => clientId) } }, select: { id: true, name: true } }),
    prisma.jobAssignment.findMany({
      where: { jobId: { in: rows.map(({ id }) => id) }, status: "Assigned" },
      select: { jobId: true, staffId: true, isLead: true }
    })
  ]);
  const clientNames = new Map(clients.map(({ id, name }) => [id, name]));
  const data = rows.map((job) => ({
    ...job, clientName: clientNames.get(job.clientId),
    assignments: assignments.filter(({ jobId }) => jobId === job.id).map(({ staffId, isLead }) => ({ staffId, isLead }))
  }));
  response.json({ data, pagination: { page: query.page, pageSize: query.pageSize, total } });
});

adminDispatchRouter.get("/jobs/:id", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const job = await prisma.job.findUnique({ where: { id } });
  if (!job) throw new HttpError(404, "Job not found.", "NOT_FOUND");
  const [client, property, history, assignments, checklists, clockEvents, summary] = await Promise.all([
    prisma.client.findUnique({ where: { id: job.clientId }, select: { id: true, name: true } }),
    prisma.property.findUnique({ where: { id: job.propertyId } }),
    prisma.jobStatusHistory.findMany({ where: { jobId: id }, orderBy: { createdAt: "desc" }, take: 100 }),
    prisma.jobAssignment.findMany({ where: { jobId: id, status: "Assigned" }, orderBy: [{ isLead: "desc" }, { assignedAt: "asc" }] }),
    prisma.jobChecklist.findMany({ where: { jobId: id }, orderBy: { createdAt: "asc" } }),
    prisma.timeEntry.findMany({
      where: { jobId: id }, orderBy: { occurredAt: "desc" }, take: 40,
      select: { id: true, staffId: true, eventType: true, occurredAt: true, distanceMeters: true, validation: true }
    }),
    job.bookingId ? prisma.booking.findUnique({ where: { id: job.bookingId }, select: { notes: true } }) : null
  ]);
  const items = await prisma.jobChecklistItem.findMany({
    where: { checklistId: { in: checklists.map(({ id }) => id) } }, orderBy: { sortOrder: "asc" }
  });
  const now = new Date();
  const locations = locationSharingAllowed(job, now) ? await prisma.jobLocation.findMany({
    where: { jobId: id, staffId: { in: assignments.map(({ staffId }) => staffId) }, observedAt: { gte: new Date(now.getTime() - 15 * 60_000) }, latitude: { not: null } },
    select: { staffId: true, latitude: true, longitude: true, accuracyMeters: true, observedAt: true }
  }) : [];
  if (locations.length) await prisma.auditLog.create({ data: auditData({
    actorUserId: request.auth!.userId, action: "JobLocationViewed", entityType: "Job", entityId: id, ip: request.ip
  }) });
  response.json({ data: { job, client, property, history, assignments, checklists, items, clockEvents, locations, specialRequests: summary?.notes ?? null } });
});

adminDispatchRouter.post("/jobs/:id/assignments", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { staffId, isLead, replaceStaffId } = z.object({
    staffId: z.uuid(), isLead: z.boolean().default(false), replaceStaffId: z.uuid().optional()
  }).refine(({ staffId, replaceStaffId }) => staffId !== replaceStaffId).parse(request.body);
  const actorUserId = request.auth!.userId;
  const assignment = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const job = await tx.job.findUnique({ where: { id } });
    if (!job) throw new HttpError(404, "Job not found.", "NOT_FOUND");
    if (!["Scheduled", "Assigned"].includes(job.status)) throw new HttpError(409, "The assignment is locked once travel or work starts.", "ASSIGNMENT_CLOSED");
    if (job.bookingId && await tx.booking.count({ where: { id: job.bookingId, status: "Pending Confirmation" } })) {
      throw new HttpError(409, "Confirm the booking before assigning a cleaner.", "BOOKING_PENDING");
    }
    const staff = await tx.staffProfile.findFirst({ where: { id: staffId, approvalStatus: "Approved" } });
    if (!staff) throw new HttpError(409, "Only approved staff may be assigned.", "STAFF_NOT_APPROVED");
    const schedule = await availabilitySnapshot(job.scheduledStart, job.scheduledEnd, tx, job.id);
    const ownAssignments = schedule.assignments.filter((entry) => entry.staffId === staffId);
    const ownJobIds = new Set(ownAssignments.map(({ jobId }) => jobId));
    if (!capacityRemaining({
      windows: schedule.windows.filter((window) => window.staffId === staffId),
      jobs: schedule.jobs.filter(({ id }) => ownJobIds.has(id)),
      assignments: ownAssignments
    }, job.scheduledStart, job.scheduledEnd)) {
      throw new HttpError(409, "This cleaner is unavailable during the appointment.", "CLEANER_UNAVAILABLE");
    }
    if (replaceStaffId) {
      const changed = await tx.jobAssignment.updateMany({
        where: { jobId: id, staffId: replaceStaffId, status: "Assigned" }, data: { status: "Reassigned", isLead: false }
      });
      if (!changed.count) throw new HttpError(409, "The original assignment is no longer active.", "ASSIGNMENT_CHANGED");
    }
    if (isLead) await tx.jobAssignment.updateMany({ where: { jobId: id, status: "Assigned", isLead: true }, data: { isLead: false } });
    const row = await tx.jobAssignment.upsert({
      where: { jobId_staffId: { jobId: id, staffId } },
      update: { assignedAt: new Date(), assignedBy: actorUserId, isLead, status: "Assigned" },
      create: { jobId: id, staffId, assignedBy: actorUserId, isLead }
    });
    if (job.status === "Scheduled") {
      await tx.job.update({ where: { id }, data: { status: "Assigned", statusUpdatedAt: new Date() } });
      await tx.jobStatusHistory.create({ data: { jobId: id, fromStatus: "Scheduled", toStatus: "Assigned", changedBy: actorUserId } });
    }
    const eventType = replaceStaffId ? "JobReassigned" : "JobAssigned";
    await dispatchSignal(tx, id, eventType, replaceStaffId ? [staffId, replaceStaffId] : [staffId]);
    await tx.auditLog.create({ data: auditData({
      actorUserId, action: eventType, entityType: "Job", entityId: id, changes: { staffId, replaceStaffId, isLead }, ip: request.ip
    }) });
    return row;
  }, scheduleTransaction);
  response.status(201).json({ data: assignment });
});

adminDispatchRouter.post("/jobs/:id/status", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { status, reason } = z.object({ status: z.enum(jobStates), reason: z.string().trim().min(3).max(500).optional() }).parse(request.body);
  const actorUserId = request.auth!.userId;
  const updated = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const job = await tx.job.findUnique({ where: { id } });
    if (!job) throw new HttpError(404, "Job not found.", "NOT_FOUND");
    assertTransition("job", job.status, status);
    if (status === "Assigned") throw new HttpError(409, "Select an approved cleaner to assign the job.", "ASSIGNMENT_REQUIRED");
    if (status === "Cancelled" && !reason) throw new HttpError(422, "Enter a reason for cancelling the job.", "REASON_REQUIRED");
    let summary: string | undefined;
    if (status === "Completed") {
      const checklists = await tx.jobChecklist.findMany({ where: { jobId: id } });
      if (checklists.some(({ completedAt }) => !completedAt)) throw new HttpError(409, "Finish the checklist before completing the job.", "CHECKLIST_INCOMPLETE");
      summary = `Service completed. ${checklists.length} checklist(s) completed.`;
    }
    const result = await tx.job.updateMany({
      where: { id, status: job.status }, data: { status, statusUpdatedAt: new Date(), serviceSummary: summary }
    });
    if (!result.count) throw new HttpError(409, "The job status changed. Refresh and try again.", "JOB_UPDATED");
    if (status === "Cancelled" && job.bookingId) {
      await tx.booking.update({ where: { id: job.bookingId }, data: { status: "Cancelled" } });
    } else if (status === "Completed" && job.bookingId) {
      await tx.booking.updateMany({ where: { id: job.bookingId, serviceId: { not: null }, status: "Confirmed" }, data: { status: "Completed" } });
    }
    await tx.jobStatusHistory.create({ data: { jobId: id, fromStatus: job.status, toStatus: status, changedBy: actorUserId, reason } });
    await dispatchSignal(tx, id, "JobStatusChanged");
    return tx.job.findUniqueOrThrow({ where: { id } });
  }, scheduleTransaction);
  response.json({ data: updated });
});

adminDispatchRouter.post("/jobs/:id/checklists", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { title, items } = z.object({
    title: z.string().trim().min(1).max(200), items: z.array(z.string().trim().min(1).max(300)).min(1).max(50)
  }).parse(request.body);
  const checklist = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const job = await tx.job.findUnique({ where: { id } });
    if (!job) throw new HttpError(404, "Job not found.", "NOT_FOUND");
    if (!["Scheduled", ...activeStatuses].includes(job.status)) throw new HttpError(409, "This job is closed.", "JOB_CLOSED");
    const row = await tx.jobChecklist.create({ data: { title, jobId: id } });
    await tx.jobChecklistItem.createMany({ data: items.map((label, sortOrder) => ({ checklistId: row.id, label, sortOrder })) });
    await dispatchSignal(tx, id, "JobChecklistCreated");
    return row;
  }, scheduleTransaction);
  response.status(201).json({ data: checklist });
});

adminDispatchRouter.patch("/jobs/:id/property-access", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const fields = z.object({
    accessNotes: z.string().trim().max(2000).nullable().optional(),
    petNotes: z.string().trim().max(1000).nullable().optional(),
    latitude: z.number().min(-90).max(90).optional(), longitude: z.number().min(-180).max(180).optional(),
    geofenceMeters: z.number().int().min(25).max(3000).optional()
  }).refine((value) => Object.keys(value).length > 0 && (value.latitude === undefined) === (value.longitude === undefined)).parse(request.body);
  const property = await prisma.$transaction(async (tx) => {
    const job = await tx.job.findUnique({ where: { id } });
    if (!job) throw new HttpError(404, "Job not found.", "NOT_FOUND");
    const row = await tx.property.update({ where: { id: job.propertyId }, data: fields, select: { id: true } });
    await tx.auditLog.create({ data: auditData({
      actorUserId: request.auth!.userId, action: "PropertyAccessUpdated", entityType: "Property", entityId: row.id,
      changes: { updatedFields: Object.keys(fields) }, ip: request.ip
    }) });
    await dispatchSignal(tx, id, "PropertyAccessUpdated");
    return row;
  });
  response.json({ data: property });
});
