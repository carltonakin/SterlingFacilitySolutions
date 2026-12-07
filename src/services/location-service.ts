import { env } from "../config/env.js";
import { prisma } from "../lib/prisma.js";

export function insideJobWindow(job: { scheduledStart: Date; scheduledEnd: Date }, now: Date) {
  return now.getTime() >= job.scheduledStart.getTime() - 30 * 60_000
    && now.getTime() <= job.scheduledEnd.getTime() + 60 * 60_000;
}

export function locationSharingAllowed(job: { scheduledStart: Date; scheduledEnd: Date; status: string }, now: Date) {
  return ["En Route", "Arrived", "In Progress"].includes(job.status) && insideJobWindow(job, now);
}

export async function redactExpiredCoordinates(now = new Date()) {
  const locationCutoff = new Date(now.getTime() - 86_400_000);
  const clockCutoff = new Date(now.getTime() - env.CLOCK_COORDINATE_RETENTION_DAYS * 86_400_000);
  await prisma.$transaction([
    prisma.jobLocation.updateMany({
      where: { observedAt: { lt: locationCutoff }, latitude: { not: null } },
      data: { latitude: null, longitude: null, accuracyMeters: null }
    }),
    prisma.timeEntry.updateMany({
      where: { occurredAt: { lt: clockCutoff }, OR: [{ latitude: { not: null } }, { longitude: { not: null } }, { accuracyMeters: { not: null } }] },
      data: { latitude: null, longitude: null, accuracyMeters: null }
    })
  ]);
}
