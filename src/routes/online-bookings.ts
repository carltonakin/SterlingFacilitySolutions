import { createHash } from "node:crypto";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { env, integrations } from "../config/env.js";
import { auditData } from "../lib/audit.js";
import { HttpError } from "../lib/http-error.js";
import { smsPhone } from "../lib/phone.js";
import { prisma } from "../lib/prisma.js";
import { createReference } from "../lib/reference.js";
import { adminBookingNotices } from "../services/booking-notice.js";
import { addDays, assertBookingCrew, businessInstant, defaultBookingPolicy, onlineSchedule, requireOnlineSlot } from "../services/online-schedule.js";
import { lockSchedule, scheduleTransaction } from "../services/scheduling-service.js";
import { postalCode, serviceAreaForPostal } from "../services/service-area.js";
import type { Prisma } from "@prisma/client";

export const publicBookingRouter = Router();
export const adminBookingRouter = Router();
const appointmentStates = ["Pending Confirmation", "Confirmed", "Cancelled", "Completed"] as const;
const slotQueries = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: "draft-8", legacyHeaders: false });
const requests = rateLimit({ windowMs: 15 * 60_000, limit: 15, standardHeaders: "draft-8", legacyHeaders: false });
const intervalInput = z.object({ serviceId: z.uuid(), from: z.iso.date(), to: z.iso.date() });

async function findService(id: string, db: Prisma.TransactionClient = prisma) {
  const service = await db.service.findFirst({ where: { id, isActive: true, estimatedMinutes: { gte: 1, lte: 1440 } } });
  if (!service) throw new HttpError(404, "This service is unavailable for online booking.", "SERVICE_UNAVAILABLE");
  return service;
}

publicBookingRouter.get("/availability", slotQueries, async (request, response) => {
  const { serviceId, from, to } = intervalInput.parse(request.query);
  const service = await findService(serviceId);
  const { days, today, last } = await onlineSchedule(from, to, service.estimatedMinutes);
  response.json({ data: { today, last, timezone: env.BUSINESS_TIMEZONE, days } });
});

const guestInput = z.strictObject({
  serviceId: z.uuid(), appointmentDate: z.iso.date(), scheduledStart: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
  idempotencyKey: z.uuid(),
  contactName: z.string().trim().min(2).max(160),
  contactEmail: z.email().max(320).transform((value) => value.toLowerCase()),
  contactPhone: z.string().trim().max(40).transform(smsPhone).pipe(z.string()),
  property: z.strictObject({
    address1: z.string().trim().min(3).max(200),
    address2: z.string().trim().max(200).optional(),
    city: z.string().trim().min(2).max(120),
    region: z.string().trim().min(2).max(80),
    postalCode: z.string().trim().min(3).max(20).transform(postalCode)
  }),
  notes: z.string().trim().max(2000).optional(),
  website: z.literal("").optional()
});

publicBookingRouter.post("/", requests, async (request, response) => {
  const { idempotencyKey: key, website: _honeypot, ...input } = guestInput.parse(request.body);
  const idempotencyKey = "online:" + key;
  const requestHash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  const reservation = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const prior = await tx.booking.findUnique({ where: { idempotencyKey } });
    if (prior) {
      if (prior.requestHash !== requestHash) throw new HttpError(409, "This booking request was already submitted with different details.", "BOOKING_KEY_CONFLICT");
      return { booking: prior, repeat: true };
    }
    const service = await findService(input.serviceId, tx);
    const coverage = await serviceAreaForPostal(input.property.postalCode, tx);
    if (coverage?.status !== "Available" || coverage.travelFee.gt(0)) {
      throw new HttpError(422, "This address requires direct booking assistance. Contact Sterling to arrange service.", "BOOKING_AREA_REVIEW");
    }
    const slot = await requireOnlineSlot({ day: input.appointmentDate, scheduledStart: input.scheduledStart, lengthMinutes: service.estimatedMinutes, tx });
    let client = await tx.client.findFirst({ where: { email: input.contactEmail }, orderBy: { createdAt: "asc" } });
    client ??= await tx.client.create({ data: { email: input.contactEmail, name: input.contactName, phone: input.contactPhone, type: service.category } });
    const property = await tx.property.create({ data: { clientId: client.id, label: "Service address", ...input.property } });
    const booking = await tx.booking.create({ data: {
      reference: createReference("SFS-B"), idempotencyKey, requestHash, serviceId: service.id, notes: input.notes,
      contactName: input.contactName, contactEmail: input.contactEmail, contactPhone: input.contactPhone,
      clientId: client.id, propertyId: property.id, scheduledStart: slot.start, scheduledEnd: slot.end,
      status: slot.confirmImmediately ? "Confirmed" : "Pending Confirmation"
    } });
    const job = await tx.job.create({ data: {
      reference: createReference("SFS-J"), bookingId: booking.id, clientId: client.id, propertyId: property.id,
      scheduledStart: slot.start, scheduledEnd: slot.end
    } });
    await tx.jobStatusHistory.create({ data: { jobId: job.id, toStatus: job.status, changedBy: client.id } });
    await dispatchRefresh(tx, job.id, "OnlineBookingScheduled");
    if (integrations.adminSms) {
      await tx.notificationOutbox.createMany({ data: adminBookingNotices(booking, service.name, env.ADMIN_SMS_RECIPIENTS) });
    }
    return { booking, repeat: false };
  }, scheduleTransaction);
  const { booking, repeat } = reservation;
  response.status(repeat ? 200 : 201).json({ data: {
    reference: booking.reference, status: booking.status, scheduledStart: booking.scheduledStart, scheduledEnd: booking.scheduledEnd
  }, idempotentReplay: repeat });
});

async function dispatchRefresh(tx: Prisma.TransactionClient, jobId: string, eventType: string, staffUserIds: string[] = []) {
  const channels = ["private:admin:dispatch", "private:job:" + jobId, ...staffUserIds.map((id) => "private:staff:" + id)];
  await tx.realtimeOutbox.createMany({ data: channels.map((channel) => ({ eventType, channel, aggregateType: "Job", aggregateId: jobId, payload: "{}" })) });
}

adminBookingRouter.get("/", async (request, response) => {
  const { from, to, serviceId, status, page, pageSize } = z.object({
    from: z.iso.date().optional(), to: z.iso.date().optional(),
    serviceId: z.uuid().optional(), status: z.enum(appointmentStates).optional(),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(30)
  }).parse(request.query);
  if (from && to && from > to) throw new HttpError(422, "The end date must follow the start date.", "INVALID_BOOKING_RANGE");
  const where = { serviceId: serviceId ?? { not: null }, status, scheduledStart: { gte: from ? businessInstant(from, 0) : undefined, lt: to ? businessInstant(addDays(to, 1), 0) : undefined } };
  const [data, total] = await Promise.all([
    prisma.booking.findMany({
      where, take: pageSize, skip: (page - 1) * pageSize, orderBy: [{ scheduledStart: "asc" }, { id: "asc" }],
      select: { id: true, reference: true, contactName: true, status: true, scheduledStart: true, scheduledEnd: true, service: { select: { id: true, name: true } } }
    }),
    prisma.booking.count({ where })
  ]);
  response.json({ data, timezone: env.BUSINESS_TIMEZONE, pagination: { page, pageSize, total } });
});

const hoursDto = z.strictObject({
  weekday: z.number().int().min(0).max(6), openMinute: z.number().int().min(0).max(1439),
  endMinute: z.number().int().min(1).max(1440), capacity: z.number().int().min(1).max(50)
}).refine(({ openMinute, endMinute }) => endMinute > openMinute, "Closing time must follow opening time.");
const settingsInput = z.strictObject({
  confirmImmediately: z.boolean(), leadMinutes: z.number().int().min(0).max(10_080),
  horizonDays: z.number().int().min(1).max(365), slotMinutes: z.union([z.literal(15), z.literal(30), z.literal(60)]),
  hours: z.array(hoursDto).max(28)
});

adminBookingRouter.get("/settings", async (_request, response) => {
  const [policy, hours, blackouts] = await Promise.all([
    prisma.bookingPolicy.findUnique({ where: { id: 1 } }),
    prisma.bookingHours.findMany({ orderBy: [{ weekday: "asc" }, { openMinute: "asc" }] }),
    prisma.bookingBlackout.findMany({ orderBy: { day: "asc" }, take: 100 })
  ]);
  response.json({ data: { policy: policy ?? defaultBookingPolicy, hours, blackouts, timezone: env.BUSINESS_TIMEZONE } });
});

adminBookingRouter.put("/settings", async (request, response) => {
  const { hours, ...policy } = settingsInput.parse(request.body);
  const ordered = hours.sort((a, b) => a.weekday - b.weekday || a.openMinute - b.openMinute);
  if (ordered.some((row, index) => index > 0 && ordered[index - 1]!.weekday === row.weekday && ordered[index - 1]!.endMinute > row.openMinute)) {
    throw new HttpError(422, "Time windows for the same day cannot overlap.", "OVERLAPPING_BUSINESS_HOURS");
  }
  await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    await tx.bookingPolicy.upsert({ where: { id: 1 }, create: { id: 1, ...policy }, update: policy });
    await tx.bookingHours.deleteMany();
    if (ordered.length) await tx.bookingHours.createMany({ data: ordered });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "OnlineBookingSettingsChanged", entityType: "BookingPolicy", entityId: "1", changes: { policy, hours: ordered }, ip: request.ip }) });
  }, scheduleTransaction);
  response.status(204).end();
});

adminBookingRouter.put("/blackouts/:day", async (request, response) => {
  const day = z.iso.date().parse(request.params.day);
  const { reason, closed } = z.strictObject({ reason: z.string().trim().max(240).default(""), closed: z.boolean() }).parse(request.body);
  await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    if (closed) await tx.bookingBlackout.upsert({ where: { day }, create: { day, reason }, update: { reason } });
    else await tx.bookingBlackout.deleteMany({ where: { day } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: closed ? "BookingBlackoutAdded" : "BookingBlackoutRemoved", entityType: "BookingBlackout", entityId: day, ip: request.ip }) });
  }, scheduleTransaction);
  response.status(204).end();
});

adminBookingRouter.get("/:id", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const booking = await prisma.booking.findFirst({ where: { id, serviceId: { not: null } }, include: { service: true } });
  if (!booking) throw new HttpError(404, "Online booking not found.", "NOT_FOUND");
  const [property, job, history] = await Promise.all([
    booking.propertyId ? prisma.property.findUnique({ where: { id: booking.propertyId }, select: { address1: true, address2: true, city: true, region: true, postalCode: true } }) : null,
    prisma.job.findFirst({ where: { bookingId: id }, select: { id: true, reference: true, status: true } }),
    prisma.auditLog.findMany({ where: { entityType: "OnlineBooking", entityId: id }, orderBy: { createdAt: "desc" }, take: 25 })
  ]);
  const { idempotencyKey: _key, requestHash: _hash, ...info } = booking;
  response.json({ data: { booking: info, property, job, history, timezone: env.BUSINESS_TIMEZONE } });
});

const actionInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("Confirm") }),
  z.strictObject({ action: z.literal("Complete"), reason: z.string().trim().min(2).max(500) }),
  z.strictObject({ action: z.literal("Cancel"), reason: z.string().trim().min(2).max(500) }),
  z.strictObject({ action: z.literal("Reschedule"), day: z.iso.date(),
    scheduledStart: z.iso.datetime({ offset: true }).transform((value) => new Date(value)), reason: z.string().trim().min(2).max(500) })
]);

adminBookingRouter.get("/:id/availability", async (request, response) => {
  const booking = await prisma.booking.findFirst({ where: { id: z.uuid().parse(request.params.id), serviceId: { not: null } } });
  if (!booking) throw new HttpError(404, "Online booking not found.", "NOT_FOUND");
  const { from, to } = intervalInput.pick({ from: true, to: true }).parse(request.query);
  const job = await prisma.job.findFirst({ where: { bookingId: booking.id } });
  const minutes = (booking.scheduledEnd.getTime() - booking.scheduledStart.getTime()) / 60_000;
  const { days } = await onlineSchedule(from, to, minutes, prisma, job?.id);
  response.json({ data: { days, timezone: env.BUSINESS_TIMEZONE } });
});

adminBookingRouter.post("/:id/action", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const action = actionInput.parse(request.body);
  const actorUserId = request.auth!.userId;
  const row = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const booking = await tx.booking.findFirst({ where: { id, serviceId: { not: null } } });
    const job = await tx.job.findFirst({ where: { bookingId: id } });
    if (!booking || !job) throw new HttpError(404, "Online booking not found.", "NOT_FOUND");
    const original = { status: booking.status, start: booking.scheduledStart, end: booking.scheduledEnd };
    const statusByAction = { Confirm: "Confirmed", Cancel: "Cancelled", Complete: "Completed" } as const;
    if (action.action !== "Reschedule" && booking.status === statusByAction[action.action]) return booking;
    if (!["Confirmed", "Pending Confirmation"].includes(booking.status)) throw new HttpError(409, "This booking is closed.", "BOOKING_CLOSED");
    const fields: Prisma.BookingUpdateInput = {};
    if (action.action === "Reschedule") {
      if (!["Scheduled", "Assigned"].includes(job.status)) throw new HttpError(409, "Only future scheduled or assigned work can be moved.", "JOB_ALREADY_STARTED");
      const lengthMinutes = (booking.scheduledEnd.getTime() - booking.scheduledStart.getTime()) / 60_000;
      const { start, end } = await requireOnlineSlot({ day: action.day, scheduledStart: action.scheduledStart, lengthMinutes, tx, ignoreJobId: job.id });
      await assertBookingCrew(tx, job.id, start, end);
      Object.assign(fields, { scheduledStart: start, scheduledEnd: end });
      await tx.job.update({ where: { id: job.id }, data: { scheduledStart: start, scheduledEnd: end, statusUpdatedAt: new Date() } });
    } else {
      fields.status = statusByAction[action.action];
      if (action.action === "Confirm" && booking.scheduledStart <= new Date()) {
        throw new HttpError(409, "Reschedule this appointment to a future time before confirming.", "BOOKING_EXPIRED");
      }
      if (action.action === "Complete" && (booking.status !== "Confirmed" || booking.scheduledStart > new Date())) {
        throw new HttpError(409, "Only confirmed appointments that have started can be completed.", "BOOKING_NOT_READY");
      }
      if (action.action === "Complete" && await tx.jobChecklist.count({ where: { jobId: job.id, completedAt: null } })) {
        throw new HttpError(409, "Finish the checklist before completing the job.", "CHECKLIST_INCOMPLETE");
      }
      if (action.action !== "Confirm") {
        if (job.status === "Cancelled" || (job.status === "Completed" && action.action === "Cancel")) {
          throw new HttpError(409, "The associated job is already closed.", "JOB_CLOSED");
        }
        if (job.status !== fields.status) {
          const status = statusByAction[action.action];
          await tx.job.update({ where: { id: job.id }, data: { status, statusUpdatedAt: new Date(), ...(status === "Completed" ? { serviceSummary: action.reason } : {}) } });
          await tx.jobStatusHistory.create({ data: { jobId: job.id, fromStatus: job.status, toStatus: status, changedBy: actorUserId, reason: action.reason } });
        }
      }
    }
    const next = await tx.booking.update({ where: { id }, data: fields });
    const crew = await tx.jobAssignment.findMany({ where: { jobId: job.id, status: "Assigned" }, select: { staffId: true } });
    const users = await tx.staffProfile.findMany({ where: { id: { in: crew.map(({ staffId }) => staffId) } }, select: { userId: true } });
    await dispatchRefresh(tx, job.id, "Booking" + action.action, users.flatMap(({ userId }) => userId ? [userId] : []));
    await tx.auditLog.create({ data: auditData({
      actorUserId, action: "OnlineBooking" + action.action, entityType: "OnlineBooking", entityId: id, ip: request.ip,
      changes: { original, next: { status: next.status, start: next.scheduledStart, end: next.scheduledEnd }, ...("reason" in action ? { reason: action.reason } : {}) }
    }) });
    return next;
  }, scheduleTransaction);
  response.json({ data: { id: row.id, reference: row.reference, status: row.status, scheduledStart: row.scheduledStart, scheduledEnd: row.scheduledEnd } });
});
