import { prisma } from "../lib/prisma.js";
import { createReference } from "../lib/reference.js";
import { availabilitySnapshot, capacityRemaining, lockSchedule, scheduleTransaction } from "./scheduling-service.js";

function nextDate(start: Date, frequency: string) {
  const date = new Date(start);
  if (frequency !== "Monthly") {
    date.setUTCDate(start.getUTCDate() + (frequency === "Bi-weekly" ? 14 : 7));
    return date;
  }
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 1);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, last));
  return date;
}

export async function generateRecurringJobs(now = new Date(), onlyRuleId?: string) {
  const horizon = new Date(now.getTime() + 7 * 86_400_000);
  const rules = await prisma.recurrenceRule.findMany({ where: { id: onlyRuleId, isActive: true, nextRunAt: { lte: horizon } }, take: 100 });
  for (const candidate of rules) {
    await prisma.$transaction(async (tx) => {
      await lockSchedule(tx);
      const rule = await tx.recurrenceRule.findFirst({ where: { id: candidate.id, isActive: true, nextRunAt: candidate.nextRunAt } });
      if (!rule?.propertyId) return;
      const contract = await tx.contract.findFirst({ where: { id: rule.contractId, status: "Active" } });
      if (!contract) return;
      const start = rule.nextRunAt;
      const end = new Date(start.getTime() + rule.durationMinutes * 60_000);
      if ((rule.endsAt && start > rule.endsAt) || (contract.endsAt && end > contract.endsAt)) {
        await tx.recurrenceRule.update({ where: { id: rule.id }, data: { isActive: false } });
        return;
      }
      if (start < now || (contract.startsAt && start < contract.startsAt)) {
        await tx.recurrenceRule.update({ where: { id: rule.id }, data: { nextRunAt: nextDate(start, rule.frequency) } });
        return;
      }
      const recurrenceKey = `${rule.id}:${start.toISOString()}`;
      const existing = await tx.job.findFirst({ where: { recurrenceKey } });
      if (!existing) {
        const schedule = await availabilitySnapshot(start, end, tx);
        if (!capacityRemaining(schedule, start, end)) return;
        const job = await tx.job.create({ data: {
          reference: createReference("SFS-J"), clientId: contract.clientId, propertyId: rule.propertyId,
          contractId: contract.id, scheduledStart: start, scheduledEnd: end, recurrenceKey
        } });
        await tx.realtimeOutbox.create({ data: {
          eventType: "ContractJobScheduled", aggregateType: "Job", aggregateId: job.id,
          channel: "private:admin:dispatch", payload: "{}"
        } });
      }
      await tx.recurrenceRule.update({ where: { id: rule.id }, data: { nextRunAt: nextDate(start, rule.frequency) } });
    }, scheduleTransaction);
  }
}
