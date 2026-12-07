import { Router } from "express";
import { z } from "zod";
import { assertTransition } from "../domain/state-machines.js";
import { auditData } from "../lib/audit.js";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";
import { createReference } from "../lib/reference.js";
import { lockSchedule, scheduleTransaction } from "../services/scheduling-service.js";
import { privateSupabase } from "../services/supabase-service.js";
import { env } from "../config/env.js";

export const adminContractsRouter = Router();
const pagination = z.object({ page: z.coerce.number().int().positive().default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25) });

adminContractsRouter.get("/templates", async (request, response) => {
  const { page, pageSize } = pagination.parse(request.query);
  const scope = z.enum(["Client", "Staff"]).default("Client").parse(request.query.scope);
  response.json({ data: await prisma.contractTemplate.findMany({
    where: { scope }, orderBy: [{ name: "asc" }, { version: "desc" }], skip: (page - 1) * pageSize, take: pageSize
  }) });
});

adminContractsRouter.post("/templates", async (request, response) => {
  const input = z.object({
    name: z.string().trim().min(2).max(200), body: z.string().trim().min(20).max(35_000),
    scope: z.enum(["Client", "Staff"]).default("Client")
  }).parse(request.body);
  const data = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const prior = await tx.contractTemplate.findFirst({ where: { name: input.name, scope: input.scope }, orderBy: { version: "desc" } });
    const template = await tx.contractTemplate.create({ data: { ...input, version: (prior?.version ?? 0) + 1 } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "ContractTemplateVersionCreated", entityType: "ContractTemplate", entityId: template.id }) });
    return template;
  }, scheduleTransaction);
  response.status(201).json({ data });
});

adminContractsRouter.get("/", async (request, response) => {
  const { page, pageSize } = pagination.parse(request.query);
  response.json({ data: await prisma.contract.findMany({
    orderBy: { createdAt: "desc" }, skip: (page - 1) * pageSize, take: pageSize
  }) });
});

adminContractsRouter.get("/:id", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const contract = await prisma.contract.findUnique({ where: { id } });
  if (!contract) throw new HttpError(404, "Contract not found.", "NOT_FOUND");
  const [client, properties, recurrences] = await Promise.all([
    prisma.client.findUnique({ where: { id: contract.clientId }, select: { name: true } }),
    prisma.property.findMany({ where: { clientId: contract.clientId }, select: { id: true, label: true, address1: true } }),
    prisma.recurrenceRule.findMany({ where: { contractId: id }, orderBy: { nextRunAt: "asc" }, take: 100 })
  ]);
  const { executedDocumentPath, ...record } = contract;
  response.json({ data: { contract: { ...record, hasDocument: Boolean(executedDocumentPath) }, client, properties, recurrences } });
});

adminContractsRouter.get("/:id/document", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const contract = await prisma.contract.findUnique({ where: { id }, select: { executedDocumentPath: true, reference: true } });
  if (!contract?.executedDocumentPath) throw new HttpError(404, "Executed agreement not found.", "NOT_FOUND");
  const { data, error } = await privateSupabase().storage.from(env.SUPABASE_STORAGE_BUCKET)
    .createSignedUrl(contract.executedDocumentPath, 60, { download: `${contract.reference}.pdf` });
  if (error || !data) throw new HttpError(502, "The executed agreement is unavailable.", "STORAGE_PROVIDER_ERROR");
  await prisma.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "ExecutedAgreementAccessed", entityType: "Contract", entityId: id }) });
  response.json({ data: { url: data.signedUrl } });
});

adminContractsRouter.post("/", async (request, response) => {
  const input = z.object({
    clientId: z.uuid(), templateId: z.uuid(), startsAt: z.coerce.date().optional(), endsAt: z.coerce.date().optional()
  }).refine(({ startsAt, endsAt }) => !startsAt || !endsAt || endsAt > startsAt).parse(request.body);
  const [template, client] = await Promise.all([
    prisma.contractTemplate.findFirst({ where: { id: input.templateId, isActive: true, scope: "Client" } }),
    prisma.client.findUnique({ where: { id: input.clientId } })
  ]);
  if (!template || !client) throw new HttpError(404, "Client or template not found.", "NOT_FOUND");
  const data = await prisma.$transaction(async (tx) => {
    const contract = await tx.contract.create({ data: {
      ...input, reference: createReference("SFS-C"), templateVersion: template.version,
      renderedBody: template.body.replaceAll("{{clientName}}", () => client.name)
    } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "ContractCreated", entityType: "Contract", entityId: contract.id }) });
    return contract;
  });
  response.status(201).json({ data });
});

adminContractsRouter.post("/:id/status", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { status } = z.object({ status: z.enum(["Sent", "Active", "Expired", "Terminated"]) }).parse(request.body);
  const data = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const current = await tx.contract.findUnique({ where: { id } });
    if (!current) throw new HttpError(404, "Contract not found.", "NOT_FOUND");
    assertTransition("contract", current.status, status);
    if (status === "Active" && !current.documentHash) throw new HttpError(409, "An executed document is required to activate this contract.", "SIGNATURE_REQUIRED");
    const record = await tx.contract.update({ where: { id }, data: { status } });
    if (status === "Sent") {
      const client = await tx.client.findUniqueOrThrow({ where: { id: record.clientId }, select: { email: true } });
      await tx.notificationOutbox.create({ data: {
        eventType: "ContractSent", aggregateType: "Contract", aggregateId: id, channel: "email", recipient: client.email,
        payload: JSON.stringify({ reference: record.reference })
      } });
    }
    if (["Expired", "Terminated"].includes(status)) {
      await tx.recurrenceRule.updateMany({ where: { contractId: id }, data: { isActive: false } });
    }
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "ContractStatusChanged", entityType: "Contract", entityId: id, changes: { from: current.status, to: status } }) });
    return record;
  }, scheduleTransaction);
  response.json({ data });
});

adminContractsRouter.post("/:id/recurrences", async (request, response) => {
  const contractId = z.uuid().parse(request.params.id);
  const input = z.object({
    propertyId: z.uuid(), frequency: z.enum(["Weekly", "Bi-weekly", "Monthly"]), nextRunAt: z.coerce.date(),
    durationMinutes: z.number().int().min(30).max(720), endsAt: z.coerce.date().optional()
  }).refine(({ nextRunAt, endsAt }) => nextRunAt > new Date() && (!endsAt || endsAt >= nextRunAt)).parse(request.body);
  const data = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const contract = await tx.contract.findUnique({ where: { id: contractId } });
    if (contract?.status !== "Active") throw new HttpError(409, "An active contract is required.", "CONTRACT_INACTIVE");
    const property = await tx.property.findFirst({ where: { id: input.propertyId, clientId: contract.clientId } });
    if (!property) throw new HttpError(404, "Property not found for this client.", "NOT_FOUND");
    const existing = await tx.recurrenceRule.findFirst({ where: { contractId, propertyId: property.id, isActive: true } });
    if (existing) throw new HttpError(409, "An active recurrence already exists for this property.", "RECURRENCE_EXISTS");
    const rule = await tx.recurrenceRule.create({ data: { contractId, ...input } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "ContractRecurrenceCreated", entityType: "Contract", entityId: contractId, changes: { recurrenceId: rule.id } }) });
    return rule;
  }, scheduleTransaction);
  response.status(201).json({ data });
});
