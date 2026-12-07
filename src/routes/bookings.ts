import { Prisma } from "@prisma/client";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http-error.js";
import { createReference } from "../lib/reference.js";
import { availabilitySnapshot, capacityRemaining, durationMinutes, lockSchedule, scheduleTransaction } from "../services/scheduling-service.js";
import { postalCode, serviceAreaForPostal } from "../services/service-area.js";
import { smsPhone } from "../lib/phone.js";

export const bookingRouter = Router();
const bookingLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 15, standardHeaders: "draft-8", legacyHeaders: false });

bookingRouter.get("/availability", async (request, response) => {
  const query = z.object({
    from: z.coerce.date(),
    to: z.coerce.date(),
    quoteReference: z.string().max(40).optional()
  }).refine((value) => value.to > value.from && value.to.getTime() - value.from.getTime() <= 31 * 24 * 60 * 60_000, {
    message: "Availability range must be between 1 minute and 31 days."
  }).parse(request.query);
  const quote = query.quoteReference ? await prisma.quote.findUnique({ where: { reference: query.quoteReference } }) : undefined;
  if (query.quoteReference && !quote) throw new HttpError(404, "Quote not found.", "QUOTE_NOT_FOUND");
  const snapshot = await availabilitySnapshot(query.from, query.to);
  const duration = durationMinutes(quote ?? undefined) * 60_000;
  const slots = new Map<number, { startsAt: Date; endsAt: Date; remainingCapacity: number }>();
  for (const window of snapshot.windows) {
    for (let time = window.startsAt.getTime(); time + duration <= Math.min(window.endsAt.getTime(), query.to.getTime()); time += duration) {
      if (time < Math.max(Date.now(), query.from.getTime()) || slots.has(time)) continue;
      const startsAt = new Date(time);
      const endsAt = new Date(time + duration);
      const remainingCapacity = capacityRemaining(snapshot, startsAt, endsAt);
      if (remainingCapacity) slots.set(time, { startsAt, endsAt, remainingCapacity });
    }
  }
  response.json({ data: [...slots.values()].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime()) });
});

const bookingInput = z.object({
  quoteReference: z.string().trim().min(5).max(40),
  idempotencyKey: z.string().trim().min(12).max(100),
  scheduledStart: z.coerce.date(),
  scheduledEnd: z.coerce.date(),
  property: z.object({
    label: z.string().trim().min(1).max(120).default("Primary property"),
    address1: z.string().trim().min(3).max(200),
    address2: z.string().trim().max(200).optional(),
    city: z.string().trim().min(2).max(120),
    region: z.string().trim().min(2).max(80),
    postalCode: z.string().trim().min(3).max(20),
    accessNotes: z.string().trim().max(2000).optional(),
    petNotes: z.string().trim().max(1000).optional()
  }),
  notes: z.string().trim().max(2000).optional(),
  smsConsent: z.boolean().default(false)
}).refine((value) => value.scheduledEnd > value.scheduledStart, { path: ["scheduledEnd"], message: "End time must be after start time." });

bookingRouter.post("/", bookingLimiter, async (request, response) => {
  const input = bookingInput.parse(request.body);
  try {
    const result = await prisma.$transaction(async (tx) => {
      await lockSchedule(tx);
      const quote = await tx.quote.findUnique({ where: { reference: input.quoteReference } });
      if (!quote) throw new HttpError(404, "Quote not found.", "QUOTE_NOT_FOUND");
      const existing = await tx.booking.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) {
        if (existing.quoteId !== quote.id) throw new HttpError(409, "The booking key is already in use.", "BOOKING_KEY_CONFLICT");
        const job = await tx.job.findFirst({ where: { bookingId: existing.id } });
        return { booking: existing, job, idempotentReplay: true };
      }
      if (quote.expiresAt < new Date()) throw new HttpError(409, "This quote has expired. Request a new estimate.", "QUOTE_EXPIRED");
      if (quote.status === "Booked") throw new HttpError(409, "This quote has already been booked.", "QUOTE_BOOKED");
      if (quote.requiresAssessment) throw new HttpError(409, "This quote requires an assessment before booking.", "ASSESSMENT_REQUIRED");
      const smsRecipient = input.smsConsent ? smsPhone(quote.contactPhone) : undefined;
      if (input.smsConsent && !smsRecipient) {
        throw new HttpError(422, "Add a valid phone number to the estimate to get a text confirmation.", "INVALID_SMS_PHONE");
      }
      const coverage = await serviceAreaForPostal(input.property.postalCode, tx);
      if (coverage?.status !== "Available") {
        throw new HttpError(422, "Online booking is unavailable for this ZIP code. Contact Sterling to confirm coverage.", "OUTSIDE_SERVICE_AREA");
      }
      if (coverage.travelFee.gt(0)) {
        throw new HttpError(422, "This ZIP code has a travel fee. Contact Sterling for a quote that includes it.", "TRAVEL_QUOTE_REQUIRED");
      }
      const minutes = (input.scheduledEnd.getTime() - input.scheduledStart.getTime()) / 60_000;
      if (input.scheduledStart <= new Date() || minutes !== durationMinutes(quote)) {
        throw new HttpError(422, "Choose a future appointment with the duration shown for this estimate.", "INVALID_SLOT");
      }
      const snapshot = await availabilitySnapshot(input.scheduledStart, input.scheduledEnd, tx);
      if (!capacityRemaining(snapshot, input.scheduledStart, input.scheduledEnd)) {
        throw new HttpError(409, "That time is no longer available. Please choose another slot.", "SLOT_UNAVAILABLE");
      }
      let client = await tx.client.findFirst({ where: { email: quote.contactEmail.toLowerCase() }, orderBy: { createdAt: "asc" } });
      client ??= await tx.client.create({ data: { type: quote.serviceType, name: quote.contactName, email: quote.contactEmail.toLowerCase(), phone: quote.contactPhone } });
      const property = await tx.property.create({ data: { clientId: client.id, ...input.property, postalCode: postalCode(input.property.postalCode) } });
      const booking = await tx.booking.create({
        data: {
          reference: createReference("SFS-B"),
          idempotencyKey: input.idempotencyKey,
          quoteId: quote.id,
          clientId: client.id,
          propertyId: property.id,
          scheduledStart: input.scheduledStart,
          scheduledEnd: input.scheduledEnd,
          notes: input.notes
        }
      });
      const job = await tx.job.create({
        data: {
          reference: createReference("SFS-J"),
          bookingId: booking.id,
          clientId: client.id,
          propertyId: property.id,
          scheduledStart: input.scheduledStart,
          scheduledEnd: input.scheduledEnd
        }
      });
      await tx.jobStatusHistory.create({ data: { jobId: job.id, toStatus: "Scheduled", changedBy: client.id } });
      await tx.realtimeOutbox.create({ data: {
        eventType: "BookingScheduled", aggregateType: "Job", aggregateId: job.id, channel: "private:admin:dispatch", payload: "{}"
      } });
      await tx.quote.update({ where: { id: quote.id }, data: { status: "Booked" } });
      const lead = await tx.lead.findFirst({ where: { quoteId: quote.id } });
      if (lead) {
        await tx.leadStageHistory.create({ data: { leadId: lead.id, fromStage: lead.stage, toStage: "Booked", changedBy: client.id } });
        await tx.lead.update({ where: { id: lead.id }, data: { stage: "Booked", clientId: client.id } });
      }
      await tx.notificationOutbox.createMany({ data: [
        { eventType: "BookingConfirmed", aggregateType: "Booking", aggregateId: booking.id, channel: "email", recipient: quote.contactEmail, payload: JSON.stringify({ reference: booking.reference, scheduledStart: booking.scheduledStart }) },
        ...(smsRecipient ? [{ eventType: "BookingConfirmed", aggregateType: "Booking", aggregateId: booking.id, channel: "sms", recipient: smsRecipient, payload: JSON.stringify({ reference: booking.reference, scheduledStart: booking.scheduledStart }) }] : [])
      ] });
      return { booking, job, idempotentReplay: false };
    }, scheduleTransaction);
    const { booking, job, idempotentReplay } = result;
    response.status(idempotentReplay ? 200 : 201).json({
      data: {
        booking: { reference: booking.reference, scheduledStart: booking.scheduledStart, scheduledEnd: booking.scheduledEnd },
        job: job && { id: job.id, reference: job.reference }
      },
      idempotentReplay,
      message: "Your service is confirmed. No payment authorization was required."
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2028", "P2034"].includes(error.code)) {
      throw new HttpError(409, "The booking changed while it was being submitted. Please refresh availability and try again.", "BOOKING_CONFLICT");
    }
    throw error;
  }
});
