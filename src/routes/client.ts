import { Router } from "express";
import { z } from "zod";
import { authenticate, requireRole } from "../middleware/auth.js";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http-error.js";
import { deriveInvoiceBalance } from "../domain/finance.js";
import { hashIp } from "../lib/audit.js";
import { invoicePdf, readInvoiceDetails, statementForClient, statementPdf } from "../services/billing-service.js";
import { signerConsent, storeExecutedContract } from "../services/contract-service.js";
import { privateSupabase } from "../services/supabase-service.js";
import { env } from "../config/env.js";

export const clientRouter = Router();
clientRouter.use(authenticate, requireRole("Client", "Admin"));

async function clientForUser(userId: string, email: string) {
  let client = await prisma.client.findFirst({ where: { userId } });
  if (!client) {
    const emailMatch = await prisma.client.findFirst({ where: { email: email.toLowerCase() }, orderBy: { createdAt: "asc" } });
    if (emailMatch && !emailMatch.userId) {
      await prisma.client.updateMany({ where: { id: emailMatch.id, userId: null }, data: { userId } });
      client = await prisma.client.findFirst({ where: { id: emailMatch.id, userId } });
    }
  }
  if (!client) throw new HttpError(404, "No client account is linked to this identity yet.", "CLIENT_NOT_LINKED");
  return client;
}

clientRouter.get("/dashboard", async (request, response) => {
  const client = await clientForUser(request.auth!.userId, request.auth!.email);
  const [upcomingJobs, history, pendingChanges, invoices] = await Promise.all([
    prisma.job.findMany({ where: { clientId: client.id, scheduledStart: { gte: new Date() }, status: { not: "Cancelled" } }, orderBy: { scheduledStart: "asc" }, take: 10 }),
    prisma.job.findMany({ where: { clientId: client.id, status: "Completed" }, orderBy: { scheduledStart: "desc" }, take: 10 }),
    prisma.scheduleChangeRequest.count({ where: { clientId: client.id, status: "Pending" } }),
    prisma.invoice.findMany({ where: { clientId: client.id }, orderBy: { issuedAt: "desc" }, take: 10 })
  ]);
  response.json({ data: { client, upcomingJobs, history, pendingChanges, invoiceCount: invoices.length } });
});

clientRouter.get("/quotes", async (request, response) => {
  const data = await prisma.quote.findMany({
    where: { contactEmail: request.auth!.email.toLowerCase() },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: {
      reference: true, serviceType: true, serviceLevel: true, total: true, currency: true,
      status: true, requiresAssessment: true, createdAt: true, expiresAt: true
    }
  });
  response.setHeader("Cache-Control", "private, no-store");
  response.json({ data });
});

clientRouter.get("/jobs", async (request, response) => {
  const client = await clientForUser(request.auth!.userId, request.auth!.email);
  const jobs = await prisma.job.findMany({ where: { clientId: client.id }, orderBy: { scheduledStart: "desc" }, take: 100 });
  response.json({ data: jobs });
});

clientRouter.post("/schedule-requests", async (request, response) => {
  const input = z.object({
    jobId: z.uuid(),
    requestedStart: z.coerce.date(),
    requestedEnd: z.coerce.date(),
    reason: z.string().trim().min(5).max(1000)
  }).refine((value) => value.requestedEnd > value.requestedStart, { path: ["requestedEnd"], message: "End time must be after start time." }).parse(request.body);
  const client = await clientForUser(request.auth!.userId, request.auth!.email);
  const job = await prisma.job.findFirst({ where: { id: input.jobId, clientId: client.id } });
  if (!job) throw new HttpError(404, "Job not found.", "NOT_FOUND");
  if (!["Scheduled", "Assigned"].includes(job.status) || input.requestedStart <= new Date() ||
      input.requestedEnd.getTime() - input.requestedStart.getTime() !== job.scheduledEnd.getTime() - job.scheduledStart.getTime()) {
    throw new HttpError(422, "Choose a future time and keep the original service duration.", "INVALID_CHANGE");
  }
  const existing = await prisma.scheduleChangeRequest.findFirst({ where: { jobId: job.id, status: "Pending" } });
  if (existing) throw new HttpError(409, "A schedule change is already pending for this job.", "REQUEST_ALREADY_PENDING");
  const change = await prisma.scheduleChangeRequest.create({ data: {
    jobId: job.id,
    clientId: client.id,
    requestedStart: input.requestedStart,
    requestedEnd: input.requestedEnd,
    previousStart: job.scheduledStart,
    previousEnd: job.scheduledEnd,
    reason: input.reason
  } });
  response.status(201).json({ data: change });
});

clientRouter.get("/schedule-requests", async (request, response) => {
  const client = await clientForUser(request.auth!.userId, request.auth!.email);
  response.json({ data: await prisma.scheduleChangeRequest.findMany({ where: { clientId: client.id }, orderBy: { createdAt: "desc" }, take: 100 }) });
});

clientRouter.post("/schedule-requests/:id/withdraw", async (request, response) => {
  const client = await clientForUser(request.auth!.userId, request.auth!.email);
  const id = z.uuid().parse(request.params.id);
  const changed = await prisma.scheduleChangeRequest.updateMany({
    where: { id, clientId: client.id, status: "Pending" }, data: { status: "Withdrawn", decidedAt: new Date(), decidedBy: request.auth!.userId }
  });
  if (!changed.count) throw new HttpError(404, "Pending request not found.", "NOT_FOUND");
  response.json({ data: { id, status: "Withdrawn" } });
});

clientRouter.get("/contracts", async (request, response) => {
  const client = await clientForUser(request.auth!.userId, request.auth!.email);
  const records = await prisma.contract.findMany({ where: { clientId: client.id, status: { not: "Draft" } }, orderBy: { createdAt: "desc" }, take: 100 });
  response.json({ data: records.map(({ executedDocumentPath, renderedBody, ...row }) => ({
    ...row, hasDocument: Boolean(executedDocumentPath), renderedBody: row.status === "Sent" ? renderedBody : undefined
  })) });
});

clientRouter.post("/contracts/:id/sign", async (request, response) => {
  const input = z.object({
    signerName: z.string().trim().min(2).max(200),
    consent: z.literal(true),
    signatureData: z.string().max(350_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/)
  }).parse(request.body);
  const client = await clientForUser(request.auth!.userId, request.auth!.email);
  const contractId = z.uuid().parse(request.params.id);
  const contract = await prisma.contract.findFirst({ where: { id: contractId, clientId: client.id } });
  if (!contract) throw new HttpError(404, "A signable contract was not found.", "NOT_FOUND");
  const prior = await prisma.contractSignature.findUnique({ where: {
    contractId_signerUserId: { contractId, signerUserId: request.auth!.userId }
  } });
  if (prior) {
    response.json({ data: { id: prior.id, signedAt: prior.signedAt } });
    return;
  }
  if (contract.status !== "Sent") throw new HttpError(409, "This contract is not ready for signature.", "CONTRACT_NOT_SENT");
  const signedAt = new Date();
  const { signaturePath, ...document } = await storeExecutedContract(contract, input.signatureData, {
    name: input.signerName, email: request.auth!.email, signedAt
  });
  const signature = await prisma.$transaction(async (tx) => {
    const changed = await tx.contract.updateMany({
      where: { id: contractId, status: "Sent", documentHash: null }, data: { ...document, status: "Signed" }
    });
    if (!changed.count) throw new HttpError(409, "This agreement was already signed or changed.", "CONTRACT_CHANGED");
    const row = await tx.contractSignature.create({ data: {
      contractId: contract.id,
      signerUserId: request.auth!.userId,
      signerName: input.signerName,
      signerEmail: request.auth!.email,
      consentText: signerConsent,
      signaturePath,
      signedAt,
      ipHash: hashIp(request.ip),
      userAgent: request.header("user-agent")?.slice(0, 500)
    } });
    await tx.auditLog.create({ data: { actorUserId: request.auth!.userId, action: "ContractSigned", entityType: "Contract", entityId: contract.id, ipHash: hashIp(request.ip) } });
    return row;
  });
  response.status(201).json({ data: { id: signature.id, signedAt: signature.signedAt } });
});

clientRouter.get("/contracts/:id/document", async (request, response) => {
  const client = await clientForUser(request.auth!.userId, request.auth!.email);
  const id = z.uuid().parse(request.params.id);
  const record = await prisma.contract.findFirst({ where: { id, clientId: client.id } });
  if (!record?.executedDocumentPath) throw new HttpError(404, "Executed agreement not found.", "NOT_FOUND");
  const { data, error } = await privateSupabase().storage.from(env.SUPABASE_STORAGE_BUCKET)
    .createSignedUrl(record.executedDocumentPath, 60, { download: `${record.reference}.pdf` });
  if (error) throw new HttpError(502, "The executed agreement is unavailable.", "STORAGE_PROVIDER_ERROR");
  response.setHeader("Cache-Control", "private, no-store");
  response.json({ data: { url: data.signedUrl, documentHash: record.documentHash } });
});

clientRouter.get("/invoices", async (request, response) => {
  const client = await clientForUser(request.auth!.userId, request.auth!.email);
  const invoices = await prisma.invoice.findMany({ where: { clientId: client.id }, orderBy: { issuedAt: "desc" }, take: 100 });
  const data = await Promise.all(invoices.map(async (invoice) => {
    const [allocations, credits] = await Promise.all([
      prisma.paymentAllocation.findMany({ where: { invoiceId: invoice.id } }),
      prisma.creditAdjustment.findMany({ where: { invoiceId: invoice.id } })
    ]);
    return { ...invoice, balance: deriveInvoiceBalance({ total: Number(invoice.total), dueAt: invoice.dueAt, allocations: allocations.map((row) => Number(row.amount)), credits: credits.map((row) => Number(row.amount)) }) };
  }));
  response.json({ data });
});

clientRouter.get("/invoices/:id/pdf", async (request, response) => {
  const client = await clientForUser(request.auth!.userId, request.auth!.email);
  const record = await readInvoiceDetails(z.uuid().parse(request.params.id), client.id);
  if (!record) throw new HttpError(404, "Invoice not found.", "NOT_FOUND");
  response.type("pdf").attachment("invoice.pdf").send(await invoicePdf(record));
});

clientRouter.get("/statements", async (request, response) => {
  const query = z.object({ from: z.coerce.date(), to: z.coerce.date(), format: z.enum(["json", "pdf"]).default("json") }).refine(({ from, to }) => to >= from).parse(request.query);
  const client = await clientForUser(request.auth!.userId, request.auth!.email);
  const data = await statementForClient(client.id, query.from, query.to);
  if (query.format === "pdf") {
    response.type("pdf").attachment("billing-statement.pdf").send(await statementPdf(client.name, data));
  } else response.json({ data });
});
