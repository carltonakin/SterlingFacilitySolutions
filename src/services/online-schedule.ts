import type { Prisma } from "@prisma/client";
import { env } from "../config/env.js";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { availabilitySnapshot, capacityRemaining } from "./scheduling-service.js";

const minute = 60_000;
const dayMilliseconds = 1440 * minute;
const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: env.BUSINESS_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit"
});
const wallFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: env.BUSINESS_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});

export const defaultBookingPolicy = { confirmImmediately: false, leadMinutes: 120, horizonDays: 90, slotMinutes: 30 } as const;

export function businessDay(date: Date) {
  const parts = Object.fromEntries(dayFormat.formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function addDays(day: string, days: number) {
  return new Date(Date.parse(day + "T00:00:00Z") + days * dayMilliseconds).toISOString().slice(0, 10);
}

export function businessInstant(day: string, minutes: number) {
  const desired = Date.parse(day + "T00:00:00Z") + minutes * minute;
  let candidate = desired;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const parts = Object.fromEntries(wallFormat.formatToParts(candidate).map(({ type, value }) => [type, value]));
    const wall = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
    if (wall === desired) return new Date(candidate);
    candidate += desired - wall;
  }
  return undefined;
}

export async function onlineSchedule(
  from: string, to: string, lengthMinutes: number, db: Prisma.TransactionClient = prisma, ignoreJobId?: string, now = new Date()
) {
  const fromInstant = businessInstant(from, 0);
  const toInstant = businessInstant(addDays(to, 1), 0);
  if (!fromInstant || !toInstant || from > to || toInstant.getTime() - fromInstant.getTime() > 33 * dayMilliseconds) {
    throw new HttpError(422, "Choose a date range of up to 32 days.", "INVALID_BOOKING_RANGE");
  }
  const [policy, hours, blackouts, snapshot] = await Promise.all([
    db.bookingPolicy.findUnique({ where: { id: 1 } }),
    db.bookingHours.findMany({ orderBy: [{ weekday: "asc" }, { openMinute: "asc" }] }),
    db.bookingBlackout.findMany({ where: { day: { gte: from, lte: to } }, select: { day: true } }),
    availabilitySnapshot(fromInstant, toInstant, db, ignoreJobId)
  ]);
  const rules = policy ?? defaultBookingPolicy;
  const today = businessDay(now);
  const last = addDays(today, rules.horizonDays);
  const firstTime = now.getTime() + rules.leadMinutes * minute;
  const closed = new Set(blackouts.map(({ day }) => day));
  const days: Record<string, Array<{ start: Date; end: Date }>> = {};
  for (let day = from < today ? today : from; day <= to && day <= last; day = addDays(day, 1)) {
    if (closed.has(day)) continue;
    const weekday = new Date(day + "T12:00:00Z").getUTCDay();
    const slots = [];
    for (const window of hours.filter((row) => row.weekday === weekday)) {
      for (let startMinute = window.openMinute; startMinute + lengthMinutes <= window.endMinute; startMinute += rules.slotMinutes) {
        const start = businessInstant(day, startMinute);
        const end = businessInstant(day, startMinute + lengthMinutes);
        if (!start || !end || start.getTime() < firstTime || end.getTime() - start.getTime() !== lengthMinutes * minute) continue;
        const overlapping = snapshot.jobs.filter((job) => job.scheduledStart < end && job.scheduledEnd > start);
        if (overlapping.length < window.capacity && capacityRemaining(snapshot, start, end) > 0) slots.push({ start, end });
      }
    }
    if (slots.length) days[day] = slots;
  }
  return { today, last, days, confirmImmediately: rules.confirmImmediately };
}

export async function requireOnlineSlot(input: {
  day: string; scheduledStart: Date; lengthMinutes: number; tx: Prisma.TransactionClient; ignoreJobId?: string
}) {
  const { day, scheduledStart, lengthMinutes, tx, ignoreJobId } = input;
  const availability = await onlineSchedule(day, day, lengthMinutes, tx, ignoreJobId);
  const slot = availability.days[day]?.find(({ start }) => start.getTime() === scheduledStart.getTime());
  if (!slot) throw new HttpError(409, "That time is no longer available. Choose another appointment.", "SLOT_UNAVAILABLE");
  return { ...slot, confirmImmediately: availability.confirmImmediately };
}

export async function assertBookingCrew(tx: Prisma.TransactionClient, jobId: string, start: Date, end: Date) {
  const jobCrew = await tx.jobAssignment.findMany({ where: { jobId, status: "Assigned" }, select: { staffId: true } });
  if (!jobCrew.length) return;
  const snapshot = await availabilitySnapshot(start, end, tx, jobId);
  const available = new Set(snapshot.windows.filter(({ startsAt, endsAt }) => startsAt <= start && endsAt >= end).map(({ staffId }) => staffId));
  const busy = new Set(snapshot.assignments.map(({ staffId }) => staffId));
  if (jobCrew.some(({ staffId }) => !available.has(staffId) || busy.has(staffId))) {
    throw new HttpError(409, "The assigned crew is unavailable for this appointment.", "CREW_UNAVAILABLE");
  }
}
