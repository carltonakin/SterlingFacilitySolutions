import { Prisma } from "@prisma/client";
import { Router } from "express";
import { z } from "zod";
import { authenticate, requireRole } from "../middleware/auth.js";
import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http-error.js";
import { createReference } from "../lib/reference.js";
import { assertTransition } from "../domain/state-machines.js";
import { deriveInvoiceBalance } from "../domain/finance.js";
import { auditData } from "../lib/audit.js";
import { availabilitySnapshot, capacityRemaining, lockSchedule, scheduleTransaction } from "../services/scheduling-service.js";
import { invoiceBalance, invoicePdf, readInvoiceDetails, statementForClient, statementPdf } from "../services/billing-service.js";
import { adminContractsRouter } from "./admin-contracts.js";
import { adminDispatchRouter } from "./admin-dispatch.js";
import { adminCrmRouter } from "./admin-crm.js";
import { adminStaffDocumentsRouter } from "./staff-documents.js";
import { adminStaffAgreementsRouter } from "./staff-agreements.js";
import { adminPortfolioRouter } from "./portfolio.js";
import { privateSupabase } from "../services/supabase-service.js";
import { env, integrations } from "../config/env.js";
import { lockStaffOnboarding } from "../services/onboarding-service.js";
import { postalCode } from "../services/service-area.js";
import { adminCmsRouter } from "./cms.js";
import { adminBookingRouter } from "./online-bookings.js";
import { businessDay, requireOnlineSlot } from "../services/online-schedule.js";
import { adminBookingEvent } from "../services/booking-notice.js";
import { twilioDeliveryStatus, uncertainSms } from "../services/outbox-service.js";

export const adminRouter = Router();
adminRouter.use(authenticate, requireRole("Admin"));
adminRouter.use("/cms", adminCmsRouter);
adminRouter.use("/online-bookings", adminBookingRouter);
adminRouter.use("/contracts", adminContractsRouter);
adminRouter.use(adminDispatchRouter);
adminRouter.use(adminCrmRouter);
adminRouter.use(adminPortfolioRouter);
adminRouter.use("/staff", adminStaffDocumentsRouter);
adminRouter.use("/staff", adminStaffAgreementsRouter);

adminRouter.get("/dashboard", async (_request, response) => {
  const now = new Date();
  const [jobs, activeCleaners, pendingChanges, leads, invoices, recentPayments] = await Promise.all([
    prisma.job.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.staffProfile.count({ where: { approvalStatus: "Approved" } }),
    prisma.scheduleChangeRequest.count({ where: { status: "Pending" } }),
    prisma.lead.groupBy({ by: ["stage"], _count: { _all: true } }),
    prisma.invoice.findMany({ where: { status: { not: "Void" } }, select: { id: true, total: true, dueAt: true } }),
    prisma.payment.findMany({ orderBy: { paidAt: "desc" }, take: 8 })
  ]);
  const invoiceBalances = await Promise.all(invoices.map(async (invoice) => {
    const [allocations, credits] = await Promise.all([
      prisma.paymentAllocation.findMany({ where: { invoiceId: invoice.id } }),
      prisma.creditAdjustment.findMany({ where: { invoiceId: invoice.id } })
    ]);
    return deriveInvoiceBalance({ total: Number(invoice.total), dueAt: invoice.dueAt, allocations: allocations.map((row) => Number(row.amount)), credits: credits.map((row) => Number(row.amount)), now });
  }));
  response.json({ data: {
    jobs,
    activeCleaners,
    pendingChanges,
    leads,
    outstandingInvoiceCount: invoiceBalances.filter((item) => item.balance > 0).length,
    outstandingBalance: invoiceBalances.reduce((sum, item) => sum + item.balance, 0),
    overdueBalance: invoiceBalances.filter((item) => item.overdue).reduce((sum, item) => sum + item.balance, 0),
    recentPayments
  } });
});

adminRouter.get("/notifications", async (request, response) => {
  const { status, channel, aggregateId, bookingAlerts, page, pageSize } = z.object({
    status: z.enum(["Pending", "Processing", "Accepted", "Sent", "Delivered", "Retry", "Failed"]).optional(),
    channel: z.enum(["email", "sms", "storage"]).optional(),
    aggregateId: z.uuid().optional(),
    bookingAlerts: z.literal("true").optional(),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25)
  }).parse(request.query);
  const where = { status, channel, aggregateId, eventType: bookingAlerts ? adminBookingEvent : undefined };
  const [data, total] = await Promise.all([
    prisma.notificationOutbox.findMany({
      where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * pageSize, take: pageSize,
      select: {
        id: true, eventType: true, aggregateType: true, channel: true, status: true, attempts: true,
        nextAttemptAt: true, lastError: true, createdAt: true, processedAt: true, manualRetries: true, providerId: true
      }
    }),
    prisma.notificationOutbox.count({ where })
  ]);
  response.setHeader("Cache-Control", "private, no-store");
  response.json({ data, pagination: { page, pageSize, total } });
});

adminRouter.get("/notifications/settings", (_request, response) => {
  response.json({ data: { provider: env.SMS_PROVIDER ?? "disabled", enabled: integrations.adminSms, recipientCount: env.ADMIN_SMS_RECIPIENTS.length } });
});

adminRouter.post("/notifications/:id/retry", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { providerChecked } = z.strictObject({ providerChecked: z.boolean().default(false) }).parse(request.body ?? {});
  await prisma.$transaction(async (tx) => {
    const event = await tx.notificationOutbox.findFirst({ where: { id, eventType: adminBookingEvent } });
    if (!event || event.status !== "Failed" || event.manualRetries >= 3) {
      throw new HttpError(409, "This booking alert is unavailable for retry.", "RETRY_UNAVAILABLE");
    }
    if (!integrations.adminSms || !env.ADMIN_SMS_RECIPIENTS.includes(event.recipient)) {
      throw new HttpError(409, "The recipient or SMS configuration is no longer active.", "SMS_UNAVAILABLE");
    }
    if (event.lastError === uncertainSms && !providerChecked) {
      throw new HttpError(409, "Check Twilio and confirm that this message did not send before retrying.", "CHECK_PROVIDER");
    }
    const result = await tx.notificationOutbox.updateMany({
      where: { id, status: "Failed", attempts: event.attempts, manualRetries: event.manualRetries },
      data: { status: "Retry", nextAttemptAt: new Date(), processedAt: null, lastError: null, providerId: null, cycleAttempts: 0, manualRetries: { increment: 1 } }
    });
    if (!result.count) throw new HttpError(409, "This alert changed. Reload its latest status.", "STALE_NOTIFICATION");
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "BookingSmsRetryRequested", entityType: "NotificationOutbox", entityId: id, ip: request.ip }) });
  });
  response.status(202).json({ data: { status: "Retry" } });
});

adminRouter.post("/notifications/:id/status", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const event = await prisma.notificationOutbox.findFirst({ where: { id, eventType: adminBookingEvent, status: { in: ["Accepted", "Sent"] } } });
  if (!event?.providerId) throw new HttpError(404, "No SMS provider status is available.", "NOT_FOUND");
  const providerResult = await twilioDeliveryStatus(event.providerId);
  const status = event.status === "Sent" && providerResult === "Accepted" ? "Sent" : providerResult;
  const changed = await prisma.notificationOutbox.updateMany({
    where: { id, providerId: event.providerId, status: event.status },
    data: { status, lastError: status === "Failed" ? "Twilio reported failed or undelivered." : null, processedAt: new Date() }
  });
  if (!changed.count) throw new HttpError(409, "This alert changed. Reload its latest status.", "STALE_NOTIFICATION");
  response.json({ data: { status } });
});

adminRouter.get("/schedule-requests", async (request, response) => {
  const status = typeof request.query.status === "string" ? request.query.status : undefined;
  response.json({ data: await prisma.scheduleChangeRequest.findMany({ where: status ? { status } : {}, orderBy: { createdAt: "asc" }, take: 100 }) });
});

adminRouter.post("/schedule-requests/:id/decision", async (request, response) => {
  const input = z.object({ decision: z.enum(["Approved", "Rejected"]), reason: z.string().trim().min(2).max(1000) }).parse(request.body);
  const result = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const change = await tx.scheduleChangeRequest.findUnique({ where: { id: request.params.id } });
    if (!change) throw new HttpError(404, "Schedule request not found.", "NOT_FOUND");
    assertTransition("scheduleRequest", change.status, input.decision);
    const job = await tx.job.findUnique({ where: { id: change.jobId } });
    if (!job) throw new HttpError(404, "Related job not found.", "NOT_FOUND");
    const assigned = await tx.jobAssignment.findMany({ where: { jobId: job.id, status: "Assigned" } });
    if (input.decision === "Approved") {
      const { requestedStart: start, requestedEnd: end } = change;
      if (start <= new Date() || !["Scheduled", "Assigned"].includes(job.status) ||
          job.scheduledStart.getTime() !== change.previousStart.getTime() ||
          job.scheduledEnd.getTime() !== change.previousEnd.getTime()) {
        throw new HttpError(409, "The job or requested time changed before approval.", "SCHEDULE_STALE");
      }
      const booking = job.bookingId ? await tx.booking.findUnique({ where: { id: job.bookingId }, select: { serviceId: true } }) : null;
      if (booking?.serviceId) {
        await requireOnlineSlot({ day: businessDay(start), scheduledStart: start, lengthMinutes: (end.getTime() - start.getTime()) / 60_000, tx, ignoreJobId: job.id });
      }
      const schedule = await availabilitySnapshot(start, end, tx, job.id);
      if (!capacityRemaining(schedule, start, end) ||
          assigned.some(({ staffId }) => !capacityRemaining({
            ...schedule,
            windows: schedule.windows.filter((window) => window.staffId === staffId),
            jobs: schedule.jobs.filter((scheduled) =>
              schedule.assignments.some((a) => a.jobId === scheduled.id && a.staffId === staffId))
          }, start, end))) {
        throw new HttpError(409, "The requested time conflicts with current staffing capacity.", "SCHEDULE_CONFLICT");
      }
      await tx.job.update({ where: { id: job.id }, data: { scheduledStart: change.requestedStart, scheduledEnd: change.requestedEnd } });
      if (job.bookingId) await tx.booking.update({ where: { id: job.bookingId }, data: { scheduledStart: change.requestedStart, scheduledEnd: change.requestedEnd } });
    }
    const row = await tx.scheduleChangeRequest.update({ where: { id: change.id }, data: { status: input.decision, decisionReason: input.reason, decidedBy: request.auth!.userId, decidedAt: new Date() } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: `ScheduleRequest${input.decision}`, entityType: "ScheduleChangeRequest", entityId: change.id, changes: { oldStart: change.previousStart, newStart: change.requestedStart }, ip: request.ip }) });
    const client = await tx.client.findUniqueOrThrow({ where: { id: change.clientId } });
    const staff = input.decision === "Approved"
      ? await tx.staffProfile.findMany({ where: { id: { in: assigned.map(({ staffId }) => staffId) } }, select: { userId: true } })
      : [];
    const cleaners = await tx.user.findMany({ where: { id: { in: staff.map(({ userId }) => userId) } }, select: { email: true } });
    const recipients = new Set([client.email, ...cleaners.map(({ email }) => email)]);
    const payload = JSON.stringify({ reference: job.reference, decision: input.decision, scheduledStart: input.decision === "Approved" ? change.requestedStart : job.scheduledStart });
    await tx.notificationOutbox.createMany({
      data: [...recipients].map((recipient) => ({ eventType: "ScheduleRequestDecision", aggregateType: "ScheduleChangeRequest", aggregateId: change.id, channel: "email", recipient, payload }))
    });
    await tx.realtimeOutbox.create({ data: { eventType: "JobScheduleChanged", aggregateType: "Job", aggregateId: change.jobId, channel: `private:job:${change.jobId}`, payload } });
    return row;
  }, scheduleTransaction);
  response.json({ data: result });
});

adminRouter.get("/invoices", async (request, response) => {
  const query = z.object({
    q: z.string().trim().max(100).optional(), clientId: z.uuid().optional(),
    status: z.enum(["Unpaid", "Partially Paid", "Paid", "Overdue", "Void"]).optional(),
    from: z.coerce.date().optional(), to: z.coerce.date().optional(),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25)
  }).parse(request.query);
  const clientMatches = query.q ? await prisma.client.findMany({
    where: { OR: [{ name: { contains: query.q } }, { email: { contains: query.q } }] },
    select: { id: true }, take: 500
  }) : [];
  const where: Prisma.InvoiceWhereInput = {
    status: query.status === "Void" ? "Void" : { not: "Void" },
    clientId: query.clientId,
    ...(query.from || query.to ? { issuedAt: { gte: query.from, lte: query.to } } : {}),
    ...(query.q ? { OR: [{ invoiceNumber: { contains: query.q } }, { clientId: { in: clientMatches.map(({ id }) => id) } }] } : {})
  };
  const invoices = await prisma.invoice.findMany({ where, orderBy: [{ issuedAt: "desc" }, { id: "asc" }] });
  const [allocations, credits] = await Promise.all([
    prisma.paymentAllocation.groupBy({ by: ["invoiceId"], _sum: { amount: true } }),
    prisma.creditAdjustment.groupBy({ by: ["invoiceId"], _sum: { amount: true } })
  ]);
  const paid = new Map(allocations.map((row) => [row.invoiceId, Number(row._sum.amount ?? 0)]));
  const credited = new Map(credits.map((row) => [row.invoiceId, Number(row._sum.amount ?? 0)]));
  const ledger = invoices.map((invoice) => ({
    ...invoice, balance: deriveInvoiceBalance({ total: Number(invoice.total), dueAt: invoice.dueAt, allocations: [paid.get(invoice.id) ?? 0], credits: [credited.get(invoice.id) ?? 0] })
  }));
  const filtered = ledger.filter((invoice) => {
    if (!query.status || query.status === "Void") return true;
    return query.status === "Overdue" ? invoice.balance.overdue : invoice.balance.status === query.status;
  });
  const offset = (query.page - 1) * query.pageSize;
  const page = filtered.slice(offset, offset + query.pageSize);
  const clients = await prisma.client.findMany({ where: { id: { in: page.map(({ clientId }) => clientId) } }, select: { id: true, name: true } });
  const names = new Map(clients.map(({ id, name }) => [id, name]));
  response.json({ data: page.map((item) => ({ ...item, clientName: names.get(item.clientId) })), pagination: { page: query.page, pageSize: query.pageSize, total: filtered.length } });
});

adminRouter.post("/invoices", async (request, response) => {
  const input = z.strictObject({
    clientId: z.uuid(), jobId: z.uuid().optional(), issuedAt: z.coerce.date(), dueAt: z.coerce.date(),
    taxRate: z.number().min(0).max(100).multipleOf(0.001).default(0),
    items: z.array(z.strictObject({
      description: z.string().trim().min(1).max(300),
      quantity: z.number().positive().max(10_000).multipleOf(0.01),
      unitPrice: z.number().nonnegative().max(100_000).multipleOf(0.01)
    })).min(1).max(50)
  }).refine(({ issuedAt, dueAt }) => dueAt >= issuedAt, { message: "Due date must be on or after the invoice date." }).parse(request.body);
  const items = input.items.map(({ description, quantity, unitPrice }, sortOrder) => ({
    description, quantity, unitPrice, sortOrder, amount: new Prisma.Decimal(quantity).mul(unitPrice).toDecimalPlaces(2)
  }));
  const subtotal = items.reduce((total, item) => total.plus(item.amount), new Prisma.Decimal(0));
  const tax = subtotal.mul(input.taxRate).div(100).toDecimalPlaces(2);
  const total = subtotal.plus(tax);
  if (total.gt(9_999_999_999.99)) throw new HttpError(422, "This invoice exceeds the supported total.", "INVOICE_TOO_LARGE");
  const data = await prisma.$transaction(async (tx) => {
    const client = await tx.client.findUnique({ where: { id: input.clientId }, select: { id: true } });
    if (!client) throw new HttpError(404, "Client not found.", "NOT_FOUND");
    if (input.jobId && !await tx.job.findFirst({ where: { id: input.jobId, clientId: client.id }, select: { id: true } })) {
      throw new HttpError(404, "Job not found for this client.", "NOT_FOUND");
    }
    const invoice = await tx.invoice.create({ data: {
      invoiceNumber: createReference("SFS-I"), clientId: client.id, jobId: input.jobId, issuedAt: input.issuedAt,
      dueAt: input.dueAt, subtotal, tax, total, currency: env.BUSINESS_CURRENCY
    } });
    await tx.invoiceItem.createMany({ data: items.map((item) => ({ invoiceId: invoice.id, ...item })) });
    await tx.auditLog.create({ data: auditData({
      actorUserId: request.auth!.userId, action: "InvoiceIssued", entityType: "Invoice", entityId: invoice.id,
      changes: { clientId: client.id, numberOfItems: items.length, total: total.toFixed(2) }, ip: request.ip
    }) });
    return invoice;
  });
  response.status(201).json({ data });
});

adminRouter.get("/invoices/:id", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const record = await readInvoiceDetails(id);
  if (!record) throw new HttpError(404, "Invoice not found.", "NOT_FOUND");
  const allocations = await prisma.paymentAllocation.findMany({ where: { invoiceId: id }, select: { paymentId: true, amount: true } });
  const payments = await prisma.payment.findMany({
    where: { id: { in: allocations.map(({ paymentId }) => paymentId) } },
    select: { id: true, amount: true, paidAt: true, method: true, reference: true, status: true, recordedBy: true },
    orderBy: { paidAt: "desc" }
  });
  const actors = await prisma.user.findMany({
    where: { id: { in: [...new Set(payments.map(({ recordedBy }) => recordedBy))] } }, select: { id: true, email: true }
  });
  const actorEmail = new Map(actors.map(({ id, email }) => [id, email]));
  const allocated = new Map(allocations.map(({ paymentId, amount }) => [paymentId, amount]));
  response.json({ data: {
    ...record, payments: payments.map((payment) => ({
      ...payment, allocatedAmount: allocated.get(payment.id), recordedByEmail: actorEmail.get(payment.recordedBy)
    }))
  } });
});

adminRouter.post("/payments", async (request, response) => {
  const input = z.object({
    idempotencyKey: z.string().trim().min(12).max(100),
    clientId: z.uuid(),
    invoiceId: z.uuid(),
    amount: z.coerce.number().positive().max(1_000_000).multipleOf(0.01),
    paidAt: z.coerce.date(),
    method: z.enum(["Cash", "Check", "Bank transfer", "Card terminal", "Other"]),
    reference: z.string().trim().max(120).optional()
  }).parse(request.body);
  const duplicate = await prisma.payment.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
  if (duplicate) {
    const allocation = await prisma.paymentAllocation.findUnique({
      where: { paymentId_invoiceId: { paymentId: duplicate.id, invoiceId: input.invoiceId } }
    });
    if (!allocation || duplicate.clientId !== input.clientId || !duplicate.amount.eq(input.amount) ||
        duplicate.method !== input.method || duplicate.paidAt.getTime() !== input.paidAt.getTime() ||
        (duplicate.reference ?? "") !== (input.reference ?? "")) {
      throw new HttpError(409, "This payment key was already used with different details.", "PAYMENT_KEY_CONFLICT");
    }
    response.json({ data: duplicate, idempotentReplay: true });
    return;
  }
  const payment = await prisma.$transaction(async (tx) => {
    const invoice = await tx.invoice.findFirst({ where: { id: input.invoiceId, clientId: input.clientId, status: { not: "Void" } } });
    if (!invoice) throw new HttpError(404, "Invoice not found for this client.", "NOT_FOUND");
    const balance = await invoiceBalance(invoice, tx);
    if (input.amount > balance.balance) throw new HttpError(409, "Payment exceeds the current invoice balance.", "PAYMENT_EXCEEDS_BALANCE");
    const { invoiceId: _invoiceId, ...paymentFields } = input;
    const row = await tx.payment.create({ data: { ...paymentFields, recordedBy: request.auth!.userId, currency: invoice.currency } });
    await tx.paymentAllocation.create({ data: { paymentId: row.id, invoiceId: invoice.id, amount: input.amount } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "ManualPaymentRecorded", entityType: "Payment", entityId: row.id, changes: input, ip: request.ip }) });
    const client = await tx.client.findUniqueOrThrow({ where: { id: input.clientId } });
    await tx.notificationOutbox.create({ data: { eventType: "PaymentRecorded", aggregateType: "Payment", aggregateId: row.id, channel: "email", recipient: client.email, payload: JSON.stringify({ invoiceNumber: invoice.invoiceNumber, amount: input.amount, method: input.method }) } });
    return row;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  response.status(201).json({ data: payment });
});

adminRouter.get("/statements/:clientId", async (request, response) => {
  const clientId = z.uuid().parse(request.params.clientId);
  const { from, to, format } = z.object({ from: z.coerce.date(), to: z.coerce.date(), format: z.enum(["json", "pdf"]).default("json") }).refine((period) => period.to >= period.from).parse(request.query);
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { name: true } });
  if (!client) {
    throw new HttpError(404, "Client not found.", "NOT_FOUND");
  }
  const data = await statementForClient(clientId, from, to);
  if (format === "pdf") {
    response.type("pdf").attachment("billing-statement.pdf").send(await statementPdf(client.name, data));
  } else response.json({ data });
});

adminRouter.get("/invoices/:id/pdf", async (request, response) => {
  const record = await readInvoiceDetails(z.uuid().parse(request.params.id));
  if (!record) throw new HttpError(404, "Invoice not found.", "NOT_FOUND");
  response.type("pdf").attachment("invoice.pdf").send(await invoicePdf(record));
});

adminRouter.post("/payments/:id/reversal", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { idempotencyKey, reason } = z.object({
    idempotencyKey: z.string().min(12).max(100), reason: z.string().trim().min(3).max(500)
  }).parse(request.body);
  const result = await prisma.$transaction(async (tx) => {
    const original = await tx.payment.findUnique({ where: { id } });
    if (!original || original.reversalOfId) throw new HttpError(404, "Payment not found.", "NOT_FOUND");
    const duplicate = await tx.payment.findUnique({ where: { idempotencyKey } });
    if (duplicate?.reversalOfId === id) return { reversal: duplicate, replay: true };
    if (duplicate || original.status !== "Recorded") throw new HttpError(409, "This reversal conflicts with an existing payment entry.", "REVERSAL_CONFLICT");
    const changed = await tx.payment.updateMany({ where: { id, status: "Recorded" }, data: { status: "Reversed" } });
    if (!changed.count) throw new HttpError(409, "This payment was already reversed.", "REVERSAL_CONFLICT");
    const reversal = await tx.payment.create({ data: {
      idempotencyKey, clientId: original.clientId, amount: original.amount.negated(), currency: original.currency,
      paidAt: new Date(), method: original.method, reference: original.reference, status: "Reversal",
      reversalOfId: original.id, recordedBy: request.auth!.userId
    } });
    const allocations = await tx.paymentAllocation.findMany({ where: { paymentId: original.id } });
    await tx.paymentAllocation.createMany({ data: allocations.map(({ invoiceId, amount }) => ({ invoiceId, paymentId: reversal.id, amount: amount.negated() })) });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "ManualPaymentReversed", entityType: "Payment", entityId: reversal.id, changes: { originalId: id, reason }, ip: request.ip }) });
    return { reversal, replay: false };
  });
  response.status(result.replay ? 200 : 201).json({ data: result.reversal, idempotentReplay: result.replay });
});

adminRouter.get("/pricing", async (_request, response) => {
  response.json({ data: await prisma.pricingRule.findMany({ orderBy: [{ code: "asc" }, { version: "desc" }] }) });
});

adminRouter.post("/pricing/:code/versions", async (request, response) => {
  const input = z.object({ amount: z.coerce.number().min(0).max(100_000), effectiveFrom: z.coerce.date().default(() => new Date()) }).parse(request.body);
  const rule = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const previous = await tx.pricingRule.findFirst({ where: { code: request.params.code }, orderBy: { version: "desc" } });
    if (!previous) throw new HttpError(404, "Unknown pricing rule.", "NOT_FOUND");
    if (input.effectiveFrom <= previous.effectiveFrom) throw new HttpError(409, "Choose a time after the previous rule takes effect.", "RATE_EFFECTIVE_CONFLICT");
    if (["Discount", "Tax"].includes(previous.ruleType) && input.amount > 100 ||
        previous.ruleType === "Multiplier" && input.amount < 1) {
      throw new HttpError(422, "The amount is outside the valid range for this rule.", "INVALID_RATE");
    }
    const latest = await tx.pricingRule.aggregate({ _max: { version: true } });
    await tx.pricingRule.update({ where: { id: previous.id }, data: { effectiveTo: input.effectiveFrom } });
    const row = await tx.pricingRule.create({ data: {
      code: previous.code, label: previous.label, ruleType: previous.ruleType, serviceType: previous.serviceType,
      ...input, version: (latest._max.version ?? 0) + 1
    } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "PricingRuleVersionCreated", entityType: "PricingRule", entityId: row.id, changes: input, ip: request.ip }) });
    return row;
  }, scheduleTransaction);
  response.status(201).json({ data: rule });
});

adminRouter.get("/staff", async (_request, response) => {
  const staff = await prisma.staffProfile.findMany({ orderBy: { createdAt: "desc" }, take: 250 });
  const users = await prisma.user.findMany({ where: { id: { in: staff.map(({ userId }) => userId) } }, select: { id: true, email: true } });
  const emails = new Map(users.map(({ id, email }) => [id, email]));
  response.json({ data: staff.map((profile) => ({ ...profile, email: emails.get(profile.userId) })) });
});

adminRouter.get("/staff/:id/availability", async (request, response) => {
  const staffId = z.uuid().parse(request.params.id);
  const data = await prisma.staffAvailability.findMany({
    where: { staffId, endsAt: { gte: new Date() }, isAvailable: true }, orderBy: { startsAt: "asc" }, take: 100
  });
  response.json({ data });
});

adminRouter.post("/staff/:id/availability", async (request, response) => {
  const staffId = z.uuid().parse(request.params.id);
  const input = z.strictObject({ startsAt: z.coerce.date(), endsAt: z.coerce.date() })
    .refine(({ startsAt, endsAt }) => endsAt > startsAt && endsAt.getTime() - startsAt.getTime() <= 86_400_000, {
      message: "Availability must cover a single window of at most 24 hours."
    }).parse(request.body);
  const data = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const staff = await tx.staffProfile.findFirst({ where: { id: staffId, approvalStatus: "Approved" }, select: { id: true } });
    if (!staff) throw new HttpError(409, "Only approved staff can accept work.", "STAFF_NOT_APPROVED");
    const overlap = await tx.staffAvailability.findFirst({ where: {
      staffId, isAvailable: true, startsAt: { lt: input.endsAt }, endsAt: { gt: input.startsAt }
    } });
    if (overlap) throw new HttpError(409, "This cleaner already has availability covering part of the window.", "AVAILABILITY_OVERLAP");
    const row = await tx.staffAvailability.create({ data: { staffId, ...input } });
    await tx.auditLog.create({ data: auditData({
      actorUserId: request.auth!.userId, action: "StaffAvailabilityCreated", entityType: "StaffProfile", entityId: staffId,
      changes: { availabilityId: row.id }, ip: request.ip
    }) });
    return row;
  }, scheduleTransaction);
  response.status(201).json({ data });
});

adminRouter.get("/staff/applications", async (_request, response) => {
  response.json({ data: await prisma.staffApplication.findMany({ orderBy: { submittedAt: "desc" }, take: 100 }) });
});

adminRouter.post("/staff/applications/:id/review", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { status } = z.object({ status: z.enum(["Onboarding", "Rejected"]) }).parse(request.body);
  const data = await prisma.$transaction(async (tx) => {
    const application = await tx.staffApplication.findFirst({ where: { id, status: "Submitted" } });
    if (!application) throw new HttpError(404, "Pending application not found.", "NOT_FOUND");
    if (status === "Onboarding") {
      const users = await tx.user.findMany({ where: { email: application.email, status: "Active" }, take: 2 });
      if (users.length !== 1) throw new HttpError(409, "The applicant must sign in with the email on the application.", "APPLICANT_NOT_LINKED");
      const user = users[0]!;
      await tx.staffProfile.upsert({ where: { userId: user.id }, update: {}, create: {
        userId: user.id, employeeNumber: createStaffNumber(), approvalStatus: "Pending"
      } });
    }
    const row = await tx.staffApplication.update({ where: { id }, data: { status, reviewedBy: request.auth!.userId, reviewedAt: new Date() } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "StaffApplicationReviewed", entityType: "StaffApplication", entityId: id, changes: { status } }) });
    return row;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  response.json({ data });
});

function createStaffNumber() {
  return `SFS-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
}

adminRouter.get("/dispatch/clock-exceptions", async (_request, response) => {
  const data = await prisma.timeEntry.findMany({
    where: { validation: { in: ["LocationDenied", "OutOfGeofence", "LowAccuracy", "NeedsSupervisor"] }, approvedBy: null },
    orderBy: { occurredAt: "desc" }, take: 100,
    select: { id: true, jobId: true, eventType: true, occurredAt: true, validation: true, distanceMeters: true, accuracyMeters: true, exceptionReason: true }
  });
  response.json({ data });
});

adminRouter.post("/dispatch/clock-exceptions/:id", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { decision, reason } = z.object({ decision: z.enum(["Approved", "Rejected"]), reason: z.string().trim().min(3).max(500) }).parse(request.body);
  const validation = `Exception${decision}`;
  await prisma.$transaction(async (tx) => {
    const changed = await tx.timeEntry.updateMany({
      where: { id, approvedBy: null, validation: { in: ["LocationDenied", "OutOfGeofence", "LowAccuracy", "NeedsSupervisor"] } },
      data: { approvedBy: request.auth!.userId, validation }
    });
    if (!changed.count) throw new HttpError(409, "This exception is unavailable or has already been reviewed.", "EXCEPTION_CLOSED");
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: validation, entityType: "TimeEntry", entityId: id, changes: { reason } }) });
  });
  response.json({ data: { id, validation } });
});

adminRouter.get("/jobs/:id/media", async (request, response) => {
  const jobId = z.uuid().parse(request.params.id);
  const data = await prisma.jobMedia.findMany({
    where: { jobId, status: { not: "PendingUpload" } }, orderBy: { createdAt: "desc" }, take: 100,
    select: { id: true, mediaType: true, status: true, createdAt: true, reviewedAt: true }
  });
  response.json({ data });
});

adminRouter.get("/jobs/:id/media/:mediaId/download", async (request, response) => {
  const jobId = z.uuid().parse(request.params.id);
  const id = z.uuid().parse(request.params.mediaId);
  const media = await prisma.jobMedia.findFirst({ where: { id, jobId, status: { not: "PendingUpload" } } });
  if (!media) throw new HttpError(404, "Photo not found.", "NOT_FOUND");
  const { data, error } = await privateSupabase().storage.from(env.SUPABASE_STORAGE_BUCKET)
    .createSignedUrl(media.storagePath, 60, { download: true });
  if (error) throw new HttpError(502, "Photo storage is unavailable.", "STORAGE_PROVIDER_ERROR");
  await prisma.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "JobPhotoAccessed", entityType: "JobMedia", entityId: id }) });
  response.setHeader("Cache-Control", "private, no-store");
  response.json({ data: { url: data.signedUrl } });
});

adminRouter.post("/jobs/:id/media/:mediaId/review", async (request, response) => {
  const jobId = z.uuid().parse(request.params.id);
  const id = z.uuid().parse(request.params.mediaId);
  const { status } = z.object({ status: z.enum(["Approved", "Rejected"]) }).parse(request.body);
  await prisma.$transaction(async (tx) => {
    const changed = await tx.jobMedia.updateMany({
      where: { id, jobId, status: "PendingReview" },
      data: { status, reviewedBy: request.auth!.userId, reviewedAt: new Date() }
    });
    if (!changed.count) throw new HttpError(409, "This photo is unavailable or already reviewed.", "MEDIA_CLOSED");
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: "JobPhotoReviewed", entityType: "JobMedia", entityId: id, changes: { status } }) });
  });
  response.json({ data: { id, status } });
});

adminRouter.post("/staff/:id/approval", async (request, response) => {
  const id = z.uuid().parse(request.params.id);
  const { status } = z.object({ status: z.enum(["Approved", "Rejected", "Suspended"]) }).parse(request.body);
  const updated = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    await lockStaffOnboarding(tx, id);
    const staff = await tx.staffProfile.findUniqueOrThrow({ where: { id } });
    if (status === "Approved" && staff.onboardingPercent !== 100) throw new HttpError(409, "Complete required onboarding before approving this staff member.", "ONBOARDING_INCOMPLETE");
    const row = await tx.staffProfile.update({ where: { id }, data: { approvalStatus: status } });
    if (status === "Approved") await tx.roleAssignment.upsert({ where: { userId_role: { userId: staff.userId, role: "Cleaner" } }, update: {}, create: { userId: staff.userId, role: "Cleaner", grantedBy: request.auth!.userId } });
    await tx.auditLog.create({ data: auditData({ actorUserId: request.auth!.userId, action: `Staff${status}`, entityType: "StaffProfile", entityId: staff.id, ip: request.ip }) });
    return row;
  }, scheduleTransaction);
  response.json({ data: updated });
});

adminRouter.get("/service-areas", async (_request, response) => {
  response.json({ data: await prisma.serviceArea.findMany({ orderBy: [{ postalCode: "asc" }, { createdAt: "desc" }] }) });
});

adminRouter.post("/testimonials", async (request, response) => {
  const input = z.object({
    displayName: z.string().trim().min(2).max(120),
    quote: z.string().trim().min(10).max(1000),
    publicationPermission: z.literal(true)
  }).parse(request.body);
  const testimonial = await prisma.$transaction(async (tx) => {
    const row = await tx.testimonial.create({ data: {
      displayName: input.displayName, quote: input.quote, approvedAt: new Date(), isPublished: true
    } });
    await tx.auditLog.create({ data: auditData({
      actorUserId: request.auth!.userId, action: "TestimonialPublished", entityType: "Testimonial", entityId: row.id
    }) });
    return row;
  });
  response.status(201).json({ data: testimonial });
});

adminRouter.post("/service-areas", async (request, response) => {
  const input = z.object({ postalCode: z.string().trim().min(3).max(20), community: z.string().trim().min(2).max(160), region: z.string().trim().max(160).optional(), status: z.enum(["Available", "Waitlist", "Unavailable"]), travelFee: z.coerce.number().min(0).default(0) }).parse(request.body);
  const data = await prisma.$transaction(async (tx) => {
    await lockSchedule(tx);
    const row = await tx.serviceArea.create({ data: { ...input, postalCode: postalCode(input.postalCode) } });
    await tx.auditLog.create({ data: auditData({
      actorUserId: request.auth!.userId, action: "ServiceAreaAdded", entityType: "ServiceArea", entityId: row.id,
      changes: { postalCode: row.postalCode, status: row.status }, ip: request.ip
    }) });
    return row;
  }, scheduleTransaction);
  response.status(201).json({ data });
});
