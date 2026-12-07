import type { Prisma } from "@prisma/client";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";

export async function lockSchedule(tx: Prisma.TransactionClient) {
  const [lock] = await tx.$queryRaw<Array<{ result: number }>>`
    DECLARE @result int;
    EXEC @result = sp_getapplock
      @Resource = 'Sterling:StaffSchedule',
      @LockMode = 'Exclusive',
      @LockOwner = 'Transaction',
      @LockTimeout = 10000;
    SELECT @result AS result;
  `;
  if (!lock || lock.result < 0) {
    throw new HttpError(409, "The schedule is being updated. Please try again.", "SCHEDULE_BUSY");
  }
}

export const scheduleTransaction = { maxWait: 20_000, timeout: 20_000 } as const;

export function durationMinutes(quote?: { serviceType: string; serviceLevel: string; squareFeet: number }) {
  if (!quote) return 120;
  const areaPerBlock = quote.serviceType === "Commercial" ? 2000 : 1200;
  const extraBlocks = Math.max(0, Math.ceil(quote.squareFeet / areaPerBlock) - 1);
  const levelMinutes = quote.serviceLevel === "Deep Clean" ? 60 : quote.serviceLevel === "Post-Construction" ? 120 : 0;
  return 120 + extraBlocks * 30 + levelMinutes;
}

export async function availabilitySnapshot(
  from: Date,
  to: Date,
  db: Prisma.TransactionClient = prisma,
  ignoreJobId?: string
) {
  const [staff, activeWindows, jobs] = await Promise.all([
    db.staffProfile.findMany({ where: { approvalStatus: "Approved" }, select: { id: true } }),
    db.staffAvailability.findMany({
      where: { isAvailable: true, startsAt: { lt: to }, endsAt: { gt: from } }
    }),
    db.job.findMany({
      where: { id: { not: ignoreJobId }, status: { notIn: ["Cancelled", "Completed"] }, scheduledStart: { lt: to }, scheduledEnd: { gt: from } },
      select: { id: true, scheduledStart: true, scheduledEnd: true }
    })
  ]);
  const approved = new Set(staff.map(({ id }) => id));
  const windows = activeWindows.filter((window) => approved.has(window.staffId));
  const assignments = await db.jobAssignment.findMany({
    where: { jobId: { in: jobs.map(({ id }) => id) }, status: "Assigned" },
    select: { jobId: true, staffId: true }
  });
  return { windows, jobs, assignments };
}

export function capacityRemaining(
  { windows, jobs, assignments }: Awaited<ReturnType<typeof availabilitySnapshot>>,
  start: Date,
  end: Date
) {
  const slotsByStaff = new Map<string, number>();
  for (const window of windows) {
    if (window.startsAt <= start && window.endsAt >= end) {
      slotsByStaff.set(window.staffId, Math.max(window.capacity, slotsByStaff.get(window.staffId) ?? 0));
    }
  }
  const overlapping = jobs.filter((job) => job.scheduledStart < end && job.scheduledEnd > start);
  const busyIds = new Set(overlapping.map(({ id }) => id));
  const assignedJobs = new Set<string>();
  for (const assignment of assignments) {
    if (busyIds.has(assignment.jobId) && slotsByStaff.has(assignment.staffId)) {
      assignedJobs.add(assignment.jobId);
      slotsByStaff.set(assignment.staffId, Math.max(0, (slotsByStaff.get(assignment.staffId) ?? 0) - 1));
    }
  }
  const capacity = [...slotsByStaff.values()].reduce((sum, value) => sum + value, 0);
  return Math.max(0, capacity - overlapping.length + assignedJobs.size);
}
