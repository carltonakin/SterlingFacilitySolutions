import type { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { assertTransition } from "../domain/state-machines.js";
import { auditData } from "../lib/audit.js";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";

export const adminCrmRouter = Router();
const leadStage = z.enum(["New Quote", "Contacted", "Booked", "Completed"]);

async function lockLead(tx: Prisma.TransactionClient, id: string) {
  const [row] = await tx.$queryRaw<Array<{ present: number }>>`
    SELECT 1 AS present FROM dbo.leads WITH (UPDLOCK, HOLDLOCK)
    WHERE id = CONVERT(uniqueidentifier, ${id})
  `;
  if (!row) throw new HttpError(404, "Lead not found.", "NOT_FOUND");
}

async function updateNextFollowUp(tx: Prisma.TransactionClient, leadId: string) {
  const next = await tx.leadFollowUp.findFirst({
    where: { leadId, status: "Pending" }, orderBy: { dueAt: "asc" }, select: { dueAt: true }
  });
  await tx.lead.update({ where: { id: leadId }, data: { nextFollowUp: next?.dueAt ?? null } });
}

adminCrmRouter.get("/leads/owners", async (_request, response) => {
  const admins = await prisma.roleAssignment.findMany({ where: { role: "Admin" }, select: { userId: true } });
  const data = await prisma.user.findMany({
    where: { status: "Active", id: { in: admins.map(({ userId }) => userId) } },
    select: { id: true, email: true }, orderBy: { email: "asc" }
  });
  response.json({ data });
});

adminCrmRouter.get("/leads", async (request, response) => {
  const query = z.object({
    stage: leadStage.optional(), q: z.string().trim().max(120).optional(),
    assignedTo: z.uuid().optional(), due: z.enum(["overdue", "scheduled"]).optional(),
    page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25)
  }).parse(request.query);
  const where: Prisma.LeadWhereInput = {
    stage: query.stage, assignedTo: query.assignedTo,
    ...(query.due && { nextFollowUp: query.due === "overdue" ? { lte: new Date() } : { not: null } }),
    ...(query.q && { OR: ["name", "email", "phone"].map((field) => ({ [field]: { contains: query.q } })) })
  };
  const [data, total] = await Promise.all([
    prisma.lead.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "asc" }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    prisma.lead.count({ where })
  ]);
  response.json({ data, pagination: { page: query.page, pageSize: query.pageSize, total } });
});

adminCrmRouter.get("/leads/:id", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const lead = await prisma.lead.findUnique({ where: { id } });
  if (!lead) throw new HttpError(404, "Lead not found.", "NOT_FOUND");
  const [quote, client, stages, followUps, communications] = await Promise.all([
    lead.quoteId ? prisma.quote.findUnique({ where: { id: lead.quoteId }, select: { reference: true, total: true, currency: true, status: true } }) : null,
    lead.clientId ? prisma.client.findUnique({ where: { id: lead.clientId }, select: { id: true, name: true } }) : null,
    prisma.leadStageHistory.findMany({ where: { leadId: id }, orderBy: { createdAt: "desc" }, take: 100 }),
    prisma.leadFollowUp.findMany({ where: { leadId: id }, orderBy: { dueAt: "asc" }, take: 100 }),
    prisma.communicationLog.findMany({
      where: { OR: [{ leadId: id }, ...(lead.clientId ? [{ clientId: lead.clientId, leadId: null }] : [])] },
      orderBy: { createdAt: "desc" }, take: 100
    })
  ]);
  response.json({ data: { lead, quote, client, stages, followUps, communications } });
});

adminCrmRouter.post("/leads/:id/stage", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { stage } = z.object({ stage: leadStage }).parse(request.body);
  const actorUserId = request.auth!.userId;
  const data = await prisma.$transaction(async (tx) => {
    await lockLead(tx, id);
    const lead = await tx.lead.findUniqueOrThrow({ where: { id } });
    assertTransition("lead", lead.stage, stage);
    const row = await tx.lead.update({ where: { id }, data: { stage } });
    await tx.leadStageHistory.create({ data: { leadId: id, fromStage: lead.stage, toStage: stage, changedBy: actorUserId } });
    return row;
  });
  response.json({ data });
});

adminCrmRouter.post("/leads/:id/assignment", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { assignedTo } = z.object({ assignedTo: z.uuid().nullable() }).parse(request.body);
  const actorUserId = request.auth!.userId;
  const data = await prisma.$transaction(async (tx) => {
    await lockLead(tx, id);
    if (assignedTo) {
      const [user, role] = await Promise.all([
        tx.user.findFirst({ where: { id: assignedTo, status: "Active" } }),
        tx.roleAssignment.findUnique({ where: { userId_role: { userId: assignedTo, role: "Admin" } } })
      ]);
      if (!user || !role) throw new HttpError(422, "Select an active administrator.", "INVALID_LEAD_OWNER");
    }
    const row = await tx.lead.update({ where: { id }, data: { assignedTo } });
    await tx.auditLog.create({ data: auditData({ actorUserId, action: "LeadOwnerUpdated", entityType: "Lead", entityId: id, changes: { assignedTo } }) });
    return row;
  });
  response.json({ data });
});

adminCrmRouter.post("/leads/:id/follow-ups", async (request, response) => {
  const leadId = z.uuid().parse(request.params.id);
  const input = z.object({ description: z.string().trim().min(3).max(500), dueAt: z.coerce.date() }).parse(request.body);
  const data = await prisma.$transaction(async (tx) => {
    await lockLead(tx, leadId);
    const row = await tx.leadFollowUp.create({ data: { ...input, leadId, createdBy: request.auth!.userId } });
    await updateNextFollowUp(tx, leadId);
    return row;
  });
  response.status(201).json({ data });
});

adminCrmRouter.post("/leads/:id/follow-ups/:taskId/decision", async (request, response) => {
  const leadId = z.uuid().parse(request.params.id);
  const id = z.uuid().parse(request.params.taskId);
  const { status } = z.object({ status: z.enum(["Completed", "Cancelled"]) }).parse(request.body);
  const data = await prisma.$transaction(async (tx) => {
    await lockLead(tx, leadId);
    const changed = await tx.leadFollowUp.updateMany({
      where: { id, leadId, status: "Pending" }, data: { status, closedAt: new Date(), closedBy: request.auth!.userId }
    });
    if (!changed.count) throw new HttpError(409, "Follow-up is unavailable or already closed.", "FOLLOW_UP_CLOSED");
    await updateNextFollowUp(tx, leadId);
    return tx.leadFollowUp.findUniqueOrThrow({ where: { id } });
  });
  response.json({ data });
});

adminCrmRouter.post("/leads/:id/communications", async (request, response) => {
  const leadId = z.uuid().parse(request.params.id);
  const input = z.object({
    channel: z.enum(["Phone", "Email", "SMS", "In Person"]),
    direction: z.enum(["Inbound", "Outbound"]),
    subject: z.string().trim().min(3).max(300),
    bodySummary: z.string().trim().max(1000).optional()
  }).parse(request.body);
  const lead = await prisma.lead.findUnique({ where: { id: leadId } });
  if (!lead) throw new HttpError(404, "Lead not found.", "NOT_FOUND");
  const recipient = ["Phone", "SMS"].includes(input.channel) ? (lead.phone ?? lead.email) : lead.email;
  const data = await prisma.$transaction(async (tx) => {
    const row = await tx.communicationLog.create({ data: { ...input, leadId, clientId: lead.clientId, recipient, deliveryStatus: "Logged manually" } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "LeadCommunicationLogged", entityType: "Lead", entityId: leadId, changes: { communicationId: row.id } }) });
    return row;
  });
  response.status(201).json({ data });
});
