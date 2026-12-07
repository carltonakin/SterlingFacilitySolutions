import request from "supertest";
import { afterAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { jwtVerify, SignJWT } from "jose";
import { generateRecurringJobs } from "../src/services/recurrence-service.js";

const testKey = crypto.getRandomValues(new Uint8Array(32));
const issuer = "https://synthetic.example.invalid/auth/v1";
const app = createApp({ identityVerifier: async (token) => (await jwtVerify(token, testKey, {
  issuer, audience: "authenticated", requiredClaims: ["sub", "exp", "email"], algorithms: ["HS256"]
})).payload });
const testSubject = crypto.randomUUID();
const email = `${testSubject}@example.invalid`;
async function signToken(subject: string, email: string, expiry = "5m") {
  return new SignJWT({ email }).setProtectedHeader({ alg: "HS256" }).setIssuer(issuer)
    .setAudience("authenticated").setSubject(subject).setExpirationTime(expiry).sign(testKey);
}

const bearer = { type: "bearer" as const };

async function fixtureUser(role: "Admin" | "Cleaner" | "Client") {
  const subject = crypto.randomUUID();
  const email = `${subject}@example.invalid`;
  const user = await prisma.user.create({ data: { supabaseSubject: subject, email } });
  await prisma.roleAssignment.create({ data: { userId: user.id, role } });
  return { user, token: await signToken(subject, email) };
}

async function removeFixtureUser(id: string) {
  await prisma.auditLog.deleteMany({ where: { actorUserId: id } });
  await prisma.roleAssignment.deleteMany({ where: { userId: id } });
  await prisma.userProfile.deleteMany({ where: { userId: id } });
  await prisma.user.delete({ where: { id } });
}
const createdContacts: string[] = [];
const createdQuotes: string[] = [];
const createdBookings: string[] = [];
const createdJobs: string[] = [];
const createdClients: string[] = [];
const createdProperties: string[] = [];
const createdServiceAreas: string[] = [];

afterAll(async () => {
  if (createdBookings.length) await prisma.notificationOutbox.deleteMany({ where: { aggregateId: { in: createdBookings } } });
  if (createdJobs.length) await prisma.jobStatusHistory.deleteMany({ where: { jobId: { in: createdJobs } } });
  if (createdJobs.length) await prisma.realtimeOutbox.deleteMany({ where: { aggregateId: { in: createdJobs } } });
  if (createdJobs.length) await prisma.job.deleteMany({ where: { id: { in: createdJobs } } });
  if (createdBookings.length) await prisma.booking.deleteMany({ where: { id: { in: createdBookings } } });
  if (createdProperties.length) await prisma.property.deleteMany({ where: { id: { in: createdProperties } } });
  if (createdClients.length) await prisma.client.deleteMany({ where: { id: { in: createdClients } } });
  if (createdQuotes.length) {
    const quotes = { in: createdQuotes };
    const leads = await prisma.lead.findMany({ where: { quoteId: quotes }, select: { id: true } });
    await prisma.leadStageHistory.deleteMany({ where: { leadId: { in: leads.map(({ id }) => id) } } });
    await prisma.lead.deleteMany({ where: { quoteId: quotes } });
    await prisma.notificationOutbox.deleteMany({ where: { aggregateType: "Quote", aggregateId: quotes } });
    await prisma.quoteItem.deleteMany({ where: { quoteId: quotes } });
    await prisma.quote.deleteMany({ where: { id: quotes } });
  }
  if (createdContacts.length) await prisma.contactSubmission.deleteMany({ where: { id: { in: createdContacts } } });
  if (createdServiceAreas.length) await prisma.serviceArea.deleteMany({ where: { id: { in: createdServiceAreas } } });
  const testUser = await prisma.user.findUnique({ where: { supabaseSubject: testSubject } });
  if (testUser) {
    await prisma.roleAssignment.deleteMany({ where: { userId: testUser.id } });
    await prisma.userProfile.deleteMany({ where: { userId: testUser.id } });
    await prisma.user.delete({ where: { id: testUser.id } });
  }
  await prisma.$disconnect();
});

describe("SQL-backed API", () => {
  it("reports a live database connection", async () => {
    const response = await request(app).get("/health");
    expect(response.status).toBe(200);
    expect(response.body.database).toBe("connected");
  });

  it("supports dispatch assignment and reassignment while enforcing capacity and cleaner access", async () => {
    const admin = await fixtureUser("Admin");
    const first = await fixtureUser("Cleaner");
    const second = await fixtureUser("Cleaner");
    const staff = await Promise.all([first, second].map(({ user }) => prisma.staffProfile.create({
      data: { userId: user.id, employeeNumber: `TEST-${crypto.randomUUID().slice(0, 20)}`, approvalStatus: "Approved" }
    })));
    const client = await prisma.client.create({ data: { name: "Synthetic dispatch client", email: "dispatch@example.invalid" } });
    const property = await prisma.property.create({ data: {
      clientId: client.id, label: "Dispatch fixture", address1: "1 Synthetic Row", city: "Example", region: "MD", postalCode: "00000"
    } });
    const scheduledStart = new Date(Date.now() + 60 * 86_400_000);
    const scheduledEnd = new Date(scheduledStart.getTime() + 3_600_000);
    await prisma.staffAvailability.createMany({ data: staff.map(({ id }) => ({ staffId: id, startsAt: scheduledStart, endsAt: scheduledEnd })) });
    const jobs = await Promise.all([1, 2].map(() => prisma.job.create({ data: {
      reference: `TEST-DISPATCH-${crypto.randomUUID().slice(0, 20)}`, clientId: client.id, propertyId: property.id, scheduledStart, scheduledEnd
    } })));
    const jobId = jobs[0]!.id;
    const ids = jobs.map(({ id }) => id);
    const assignment = (id: string, body: object) => request(app).post(`/api/admin/jobs/${id}/assignments`).auth(admin.token, bearer).send(body);
    try {
      const [a, b] = staff;
      expect((await assignment(jobId, { staffId: a!.id, isLead: true })).status).toBe(201);
      expect((await assignment(jobs[1]!.id, { staffId: a!.id })).body.error.code).toBe("CLEANER_UNAVAILABLE");
      expect((await assignment(jobId, { staffId: b!.id, replaceStaffId: a!.id, isLead: true })).status).toBe(201);
      expect((await request(app).get(`/api/cleaner/jobs/${jobId}`).auth(first.token, bearer)).status).toBe(404);
      expect((await request(app).get(`/api/cleaner/jobs/${jobId}`).auth(second.token, bearer)).status).toBe(200);
      expect((await request(app).patch(`/api/admin/jobs/${jobId}/property-access`).auth(admin.token, bearer)
        .send({ accessNotes: "Synthetic restricted note" })).status).toBe(200);
      const detail = await request(app).get(`/api/admin/jobs/${jobId}`).auth(admin.token, bearer);
      expect(detail.body.data).toMatchObject({
        property: { accessNotes: "Synthetic restricted note" },
        assignments: [{ staffId: b!.id, isLead: true }], history: [{ toStatus: "Assigned" }]
      });
      const filtered = await request(app).get("/api/admin/jobs").auth(admin.token, bearer).query({ staffId: a!.id, clientId: client.id });
      expect(filtered.body.data).toEqual([]);
      expect(await prisma.realtimeOutbox.count({ where: { aggregateId: jobId, channel: "private:admin:dispatch", eventType: "JobReassigned" } })).toBe(1);

      const location = { consent: true, latitude: 0, longitude: 0, accuracyMeters: 20 };
      const locationRoute = `/api/cleaner/jobs/${jobId}/location`;
      const dispatchRoute = `/api/admin/jobs/${jobId}`;
      expect((await request(app).post(locationRoute).auth(second.token, bearer).send(location)).status).toBe(403);
      await prisma.job.update({ where: { id: jobId }, data: {
        scheduledStart: new Date(Date.now() - 60_000), scheduledEnd: new Date(Date.now() + 3600_000)
      } });
      expect((await request(app).post(`${dispatchRoute}/status`).auth(admin.token, bearer).send({ status: "En Route" })).status).toBe(200);
      expect((await request(app).post(locationRoute).auth(first.token, bearer).send(location)).status).toBe(404);
      expect((await request(app).post(locationRoute).auth(second.token, bearer).send({ ...location, consent: false })).status).toBe(400);
      expect((await request(app).post(locationRoute).auth(second.token, bearer).send(location)).status).toBe(200);
      const signal = await prisma.realtimeOutbox.findFirstOrThrow({ where: { aggregateId: jobId, eventType: "JobLocationUpdated" } });
      expect(signal).toMatchObject({ channel: "private:admin:dispatch", payload: "{}" });
      expect((await request(app).get(dispatchRoute).auth(admin.token, bearer)).body.data.locations).toHaveLength(1);
      expect((await request(app).post(`${dispatchRoute}/status`).auth(admin.token, bearer).send({ status: "Cancelled", reason: "Synthetic fixture" })).status).toBe(200);
      expect((await request(app).get(dispatchRoute).auth(admin.token, bearer)).body.data.locations).toEqual([]);
    } finally {
      await prisma.realtimeOutbox.deleteMany({ where: { aggregateId: { in: ids } } });
      await prisma.jobLocation.deleteMany({ where: { jobId: { in: ids } } });
      await prisma.jobStatusHistory.deleteMany({ where: { jobId: { in: ids } } });
      await prisma.jobAssignment.deleteMany({ where: { jobId: { in: ids } } });
      await prisma.job.deleteMany({ where: { id: { in: ids } } });
      await prisma.property.delete({ where: { id: property.id } });
      await prisma.client.delete({ where: { id: client.id } });
      const staffIds = staff.map(({ id }) => id);
      await prisma.staffAvailability.deleteMany({ where: { staffId: { in: staffIds } } });
      await prisma.staffProfile.deleteMany({ where: { id: { in: staffIds } } });
      for (const actor of [admin, first, second]) await removeFixtureUser(actor.user.id);
    }
  });

  it("tracks CRM stages, owners, due tasks and manually logged communications", async () => {
    const admin = await fixtureUser("Admin");
    const lead = await prisma.lead.create({ data: { name: "Synthetic CRM fixture", email: `crm-${crypto.randomUUID()}@example.invalid` } });
    const path = `/api/admin/leads/${lead.id}`;
    const post = (suffix: string, body: object) => request(app).post(`${path}/${suffix}`).auth(admin.token, bearer).send(body);
    try {
      expect((await post("assignment", { assignedTo: admin.user.id })).status).toBe(200);
      expect((await post("stage", { stage: "Contacted" })).status).toBe(200);
      const dueAt = new Date(Date.now() + 86_400_000).toISOString();
      const sooner = new Date(Date.now() + 3600_000).toISOString();
      expect((await post("follow-ups", { description: "Confirm cleaning scope", dueAt })).status).toBe(201);
      const follow = await post("follow-ups", { description: "Call lead", dueAt: sooner });
      expect(follow.status).toBe(201);
      expect((await prisma.lead.findUnique({ where: { id: lead.id } }))?.nextFollowUp?.toISOString()).toBe(sooner);
      expect((await post(`follow-ups/${follow.body.data.id}/decision`, { status: "Completed" })).status).toBe(200);
      expect((await post("communications", { channel: "Phone", direction: "Outbound", subject: "Discussed the scope" })).status).toBe(201);
      const detail = await request(app).get(path).auth(admin.token, bearer);
      expect(detail.body.data).toMatchObject({
        lead: { stage: "Contacted", assignedTo: admin.user.id, nextFollowUp: dueAt },
        stages: [{ fromStage: "New Quote", toStage: "Contacted" }],
        communications: [{ deliveryStatus: "Logged manually" }]
      });
      const list = await request(app).get("/api/admin/leads").auth(admin.token, bearer).query({ q: lead.email, stage: "Contacted", due: "scheduled" });
      expect(list.body.data.map(({ id }: { id: string }) => id)).toEqual([lead.id]);
    } finally {
      await prisma.communicationLog.deleteMany({ where: { leadId: lead.id } });
      await prisma.leadFollowUp.deleteMany({ where: { leadId: lead.id } });
      await prisma.leadStageHistory.deleteMany({ where: { leadId: lead.id } });
      await prisma.lead.delete({ where: { id: lead.id } });
      await removeFixtureUser(admin.user.id);
    }
  });

  it("restricts staff documents and only advances onboarding after admin review", async () => {
    const admin = await fixtureUser("Admin");
    const owner = await fixtureUser("Cleaner");
    const other = await fixtureUser("Cleaner");
    const staff = await Promise.all([owner, other].map(({ user }) => prisma.staffProfile.create({
      data: { userId: user.id, employeeNumber: `TEST-${crypto.randomUUID().slice(0, 20)}` }
    })));
    const [applicant, otherStaff] = staff;
    const document = await prisma.staffDocument.create({ data: {
      staffId: applicant!.id, documentType: "IDENTITY", storagePath: "synthetic/identity-test.pdf", status: "PendingReview"
    } });
    const path = `/api/admin/staff/${applicant!.id}/documents/${document.id}/review`;
    try {
      const own = await request(app).get("/api/cleaner/onboarding/documents").auth(owner.token, bearer);
      expect(own.body.data).toMatchObject([{ id: document.id, status: "PendingReview" }]);
      expect(own.body.data[0]).not.toHaveProperty("storagePath");
      const denied = await request(app).post(`/api/cleaner/onboarding/documents/${document.id}/complete`).auth(other.token, bearer);
      expect(denied.status).toBe(404);
      const wrongOwner = await request(app).post(`/api/admin/staff/${otherStaff!.id}/documents/${document.id}/review`)
        .auth(admin.token, bearer).send({ status: "Approved" });
      expect(wrongOwner.status).toBe(404);
      expect((await request(app).post(path).auth(owner.token, bearer).send({ status: "Approved" })).status).toBe(403);
      const premature = await request(app).post(`/api/admin/staff/${applicant!.id}/approval`).auth(admin.token, bearer).send({ status: "Approved" });
      expect(premature.body.error.code).toBe("ONBOARDING_INCOMPLETE");
      const approved = await request(app).post(path).auth(admin.token, bearer).send({ status: "Approved" });
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
      expect(approved.body.data.status).toBe("Approved");
      const progress = await prisma.staffProfile.findUniqueOrThrow({ where: { id: applicant!.id } });
      expect(progress.onboardingPercent).toBeGreaterThan(0);
      expect(progress.onboardingPercent).toBeLessThan(100);
    } finally {
      await prisma.staffDocument.delete({ where: { id: document.id } });
      const ids = staff.map(({ id }) => id);
      await prisma.staffOnboardingProgress.deleteMany({ where: { staffId: { in: ids } } });
      await prisma.staffProfile.deleteMany({ where: { id: { in: ids } } });
      for (const actor of [admin, owner, other]) await removeFixtureUser(actor.user.id);
    }
  });

  it("uses the attached logo on each public entry point", async () => {
    for (const route of ["/", "/portal.html", "/services/commercial-office-cleaning.html", "/services/residential-deep-cleaning", "/services/move-in-move-out.html", "/services/specialized-add-ons.html"]) {
      const page = await request(app).get(route);
      expect(page.status).toBe(200);
      expect(page.text).toContain('src="/sterling-logo.jpg"');
    }
    const asset = await request(app).get("/sterling-logo.jpg");
    expect(asset.headers["content-type"]).toBe("image/jpeg");
  });

  it("synchronizes one profile and rejects expired tokens and client access to admin", async () => {
    const token = await signToken(testSubject, email);
    const first = await request(app).get("/api/auth/profile").auth(token, { type: "bearer" });
    const second = await request(app).get("/api/auth/profile").auth(token, { type: "bearer" });
    expect(first.status).toBe(200);
    expect(second.body.data.profile.id).toBe(first.body.data.profile.id);
    expect(await prisma.userProfile.count({ where: { userId: first.body.data.userId } })).toBe(1);
    expect((await request(app).get("/api/admin/dashboard").auth(token, { type: "bearer" })).status).toBe(403);
    const expired = await signToken(testSubject, email, "-5m");
    expect((await request(app).get("/api/auth/profile").auth(expired, { type: "bearer" })).status).toBe(401);
  });

  it("looks up coverage for a ZIP and a community in SQL Server", async () => {
    const community = `Synthetic coverage ${crypto.randomUUID()}`;
    const area = await prisma.serviceArea.create({ data: { postalCode: "00099", community, status: "Available" } });
    createdServiceAreas.push(area.id);
    const zip = await request(app).get("/api/public/service-areas/check").query({ q: area.postalCode });
    const name = await request(app).get("/api/public/service-areas/check").query({ q: community });
    expect(zip.body).toMatchObject({ available: true, community });
    expect(name.body).toMatchObject({ available: true, community });
  });

  it("lists estimates and authorizes PDFs for the signed-in quote recipient", async () => {
    const quote = await prisma.quote.create({
      data: {
        reference: `TEST-PDF-${crypto.randomUUID().slice(0, 16)}`, contactName: "Synthetic PDF", contactEmail: email,
        serviceType: "Residential", serviceLevel: "Standard", frequency: "One-time", squareFeet: 1000,
        subtotal: 180, total: 180, priceVersion: 1, expiresAt: new Date(Date.now() + 86_400_000)
      }
    });
    createdQuotes.push(quote.id);
    const path = `/api/quotes/${quote.reference}/pdf`;
    const denied = await request(app).get(path);
    expect(denied.status).toBe(401);
    const token = await signToken(testSubject, email);
    expect((await request(app).get("/api/client/quotes")).status).toBe(401);
    const estimates = await request(app).get("/api/client/quotes").auth(token, bearer);
    expect(estimates.status).toBe(200);
    expect(estimates.headers["cache-control"]).toBe("private, no-store");
    expect(estimates.body.data).toContainEqual(expect.objectContaining({ reference: quote.reference }));
    expect(estimates.text).not.toContain(email);
    const other = await fixtureUser("Client");
    try {
      const unrelated = await request(app).get("/api/client/quotes").auth(other.token, bearer);
      expect(unrelated.body.data).toEqual([]);
      expect((await request(app).get(path).auth(other.token, bearer)).status).toBe(403);
    } finally { await removeFixtureUser(other.user.id); }
    const allowed = await request(app).get(path).auth(token, { type: "bearer" });
    expect(allowed.status).toBe(200);
    expect(allowed.headers["cache-control"]).toBe("private, no-store");
    expect(Buffer.from(allowed.body).subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("lets administrators inspect failed deliveries without returning contact or payload data", async () => {
    const admin = await fixtureUser("Admin");
    const aggregateId = crypto.randomUUID();
    try {
      const event = await prisma.notificationOutbox.create({ data: {
        aggregateId, aggregateType: "Quote", eventType: "QuoteCreated", channel: "email", recipient: email,
        payload: '{"fixture":true}', status: "Failed", attempts: 3, lastError: "Resend returned HTTP 400."
      } });
      const path = `/api/admin/notifications?status=Failed&aggregateId=${aggregateId}`;
      expect((await request(app).get(path).auth(await signToken(testSubject, email), bearer)).status).toBe(403);
      const response = await request(app).get(path).auth(admin.token, bearer);
      expect(response.status).toBe(200);
      expect(response.body.pagination.total).toBe(1);
      const [notice] = response.body.data;
      expect(notice).toMatchObject({ id: event.id, status: "Failed", attempts: 3, lastError: "Resend returned HTTP 400." });
      expect(notice).not.toHaveProperty("payload");
      expect(notice).not.toHaveProperty("recipient");
    } finally {
      await prisma.notificationOutbox.deleteMany({ where: { aggregateId } });
      await removeFixtureUser(admin.user.id);
    }
  });

  it("queues a text estimate only for explicit consent and a valid phone", async () => {
    const input = {
      serviceType: "Residential", serviceLevel: "Standard", frequency: "One-time", squareFeet: 1_500,
      flooringType: "Mixed", contactName: "Synthetic estimate", contactEmail: email
    };
    const invalid = await request(app).post("/api/quotes").send({ ...input, smsConsent: true });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.code).toBe("INVALID_SMS_PHONE");

    for (const smsConsent of [false, true]) {
      const saved = await request(app).post("/api/quotes").send({ ...input, smsConsent, contactPhone: "(202) 555-0172" });
      expect(saved.status).toBe(201);
      createdQuotes.push(saved.body.data.id);
      const events = await prisma.notificationOutbox.findMany({ where: { aggregateType: "Quote", aggregateId: saved.body.data.id } });
      expect(events.map(({ channel }) => channel).sort()).toEqual(smsConsent ? ["email", "sms", "storage"] : ["email", "storage"]);
      if (smsConsent) expect(events.find(({ channel }) => channel === "sms")?.recipient).toBe("+12025550172");
    }
  });

  it("reads seeded services and calculates with persisted pricing rules", async () => {
    const services = await request(app).get("/api/public/services");
    expect(services.status).toBe(200);
    expect(services.body.data).toHaveLength(4);
    const input = { serviceType: "Residential", squareFeet: 1_500, bedrooms: 3, bathrooms: 2, flooringType: "Mixed", serviceLevel: "Standard", frequency: "Monthly", addOns: ["insideOven"] };
    const estimate = await request(app).post("/api/quotes/estimate").send(input);
    expect(estimate.status).toBe(200);
    expect(estimate.body.data.total).toBeGreaterThan(0);
    expect(estimate.body.data.version).toBe(1);
    const tampered = await request(app).post("/api/quotes/estimate").send({ ...input, total: 0.01 });
    expect(tampered.status).toBe(400);
  });

  it("persists a valid contact and rejects an unauthorized portal request", async () => {
    const contact = await request(app).post("/api/public/contact").send({ name: "Integration Test", email: "integration@example.invalid", message: "This is a synthetic integration test request.", consent: true, website: "" });
    expect(contact.status).toBe(201);
    createdContacts.push(contact.body.data.id);
    const portal = await request(app).get("/api/client/jobs");
    expect(portal.status).toBe(401);
  });

  it("records and reverses a manual payment and reconciles a statement", async () => {
    const actorSubject = crypto.randomUUID();
    const token = await signToken(actorSubject, `${actorSubject}@example.invalid`);
    const auth = { type: "bearer" as const };
    const user = await prisma.user.create({ data: { supabaseSubject: actorSubject, email: `${actorSubject}@example.invalid` } });
    const client = await prisma.client.create({ data: { name: "Synthetic ledger", email: "ledger@example.invalid" } });
    const issuedAt = new Date("2026-10-01T12:00:00Z");
    let invoiceId: string | undefined;
    try {
      await prisma.roleAssignment.create({ data: { userId: user.id, role: "Admin" } });
      const created = await request(app).post("/api/admin/invoices").auth(token, auth).send({
        clientId: client.id, issuedAt: issuedAt.toISOString(), dueAt: "2026-12-20T12:00:00Z", taxRate: 0,
        items: [{ description: "Synthetic cleaning", quantity: 2, unitPrice: 62.5 }]
      });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      invoiceId = created.body.data.id;
      expect(Number(created.body.data.total)).toBe(125);
      const input = { idempotencyKey: crypto.randomUUID(), clientId: client.id, invoiceId, amount: 25, paidAt: "2026-11-01T12:00:00Z", method: "Check" };
      const payment = await request(app).post("/api/admin/payments").auth(token, auth).send(input);
      expect(payment.status, JSON.stringify(payment.body)).toBe(201);
      const duplicate = await request(app).post("/api/admin/payments").auth(token, auth).send(input);
      expect(duplicate.body).toMatchObject({ data: { id: payment.body.data.id }, idempotentReplay: true });
      const invoice = await request(app).get(`/api/admin/invoices/${invoiceId}`).auth(token, auth);
      expect(invoice.body.data).toMatchObject({
        items: [{ description: "Synthetic cleaning" }], payments: [{ id: payment.body.data.id, recordedByEmail: user.email }],
        balance: { status: "Partially Paid", balance: 100 }
      });
      const period = { from: "2026-11-01T00:00:00Z", to: new Date(Date.now() + 60_000).toISOString() };
      const statementPath = `/api/admin/statements/${client.id}`;
      const partial = await request(app).get(statementPath).auth(token, auth).query(period);
      expect(partial.body.data).toMatchObject({ openingBalance: "125.00", closingBalance: "100.00" });
      const reversal = await request(app).post(`/api/admin/payments/${payment.body.data.id}/reversal`).auth(token, auth)
        .send({ idempotencyKey: crypto.randomUUID(), reason: "Synthetic test reversal" });
      expect(reversal.status, JSON.stringify(reversal.body)).toBe(201);
      const statement = await request(app).get(statementPath).auth(token, auth).query(period);
      expect(statement.body.data).toMatchObject({ openingBalance: "125.00", closingBalance: "125.00" });
    } finally {
      const payments = await prisma.payment.findMany({ where: { clientId: client.id }, select: { id: true } });
      const ids = payments.map(({ id }) => id);
      await prisma.notificationOutbox.deleteMany({ where: { aggregateId: { in: ids } } });
      await prisma.auditLog.deleteMany({ where: { actorUserId: user.id } });
      await prisma.paymentAllocation.deleteMany({ where: { paymentId: { in: ids } } });
      await prisma.payment.deleteMany({ where: { clientId: client.id, reversalOfId: { not: null } } });
      await prisma.payment.deleteMany({ where: { clientId: client.id } });
      if (invoiceId) {
        await prisma.invoiceItem.deleteMany({ where: { invoiceId } });
        await prisma.invoice.delete({ where: { id: invoiceId } });
      }
      await prisma.client.delete({ where: { id: client.id } });
      await prisma.roleAssignment.deleteMany({ where: { userId: user.id } });
      await prisma.userProfile.deleteMany({ where: { userId: user.id } });
      await prisma.user.delete({ where: { id: user.id } });
    }
  });

  it("serializes overlapping windows with different start times and returns the same confirmation on retry", async () => {
    const serviceArea = await prisma.serviceArea.create({ data: { postalCode: "00000", community: "Synthetic booking coverage", status: "Available" } });
    createdServiceAreas.push(serviceArea.id);
    const availability = await prisma.staffAvailability.findFirst({ where: { startsAt: { gt: new Date(Date.now() + 48 * 3_600_000) }, isAvailable: true }, orderBy: { startsAt: "asc" } });
    expect(availability).toBeTruthy();
    const start = availability!.startsAt;
    const end = new Date(start.getTime() + 2 * 60 * 60_000);
    const payloads = [];
    for (const offset of [0, 30 * 60_000]) {
      const quote = await prisma.quote.create({ data: { reference: `TEST-Q-${crypto.randomUUID().slice(0, 16)}`, contactName: "Booking Test", contactEmail: `booking-${crypto.randomUUID()}@example.invalid`, serviceType: "Residential", serviceLevel: "Standard", frequency: "One-time", squareFeet: 1_000, bedrooms: 2, bathrooms: 1, flooringType: "Mixed", subtotal: 180, total: 180, priceVersion: 1, expiresAt: new Date(Date.now() + 86_400_000) } });
      createdQuotes.push(quote.id);
      payloads.push({
        idempotencyKey: crypto.randomUUID(), quoteReference: quote.reference,
        scheduledStart: new Date(start.getTime() + offset).toISOString(),
        scheduledEnd: new Date(end.getTime() + offset).toISOString(),
        property: { label: "Test property", address1: "1 Test Lane", city: "Example", region: "MD", postalCode: "00000" }
      });
    }
    const firstPayload = payloads[0]!;
    const outside = await request(app).post("/api/bookings").send({
      ...firstPayload, property: { ...firstPayload.property, postalCode: "UNLISTED-ZIP-QA" }
    });
    expect(outside.body.error.code).toBe("OUTSIDE_SERVICE_AREA");
    const results = await Promise.all(payloads.map((payload) => request(app).post("/api/bookings").send(payload)));
    for (const result of results.filter((result) => result.status === 201)) {
      const booking = await prisma.booking.findUniqueOrThrow({ where: { reference: result.body.data.booking.reference } });
      createdBookings.push(booking.id);
      createdJobs.push(result.body.data.job.id);
      if (booking.clientId) createdClients.push(booking.clientId);
      if (booking.propertyId) createdProperties.push(booking.propertyId);
    }
    expect(results.map((result) => result.status).sort()).toEqual([201, 409]);
    const winner = results.findIndex((result) => result.status === 201);
    const replay = await request(app).post("/api/bookings").send(payloads[winner]!);
    expect(replay.status).toBe(200);
    expect(replay.body.data).toEqual(results[winner]!.body.data);
  });

  it("generates one recurring job when two workers see the same occurrence", async () => {
    const startWindow = await prisma.staffAvailability.findFirstOrThrow({
      where: { startsAt: { gt: new Date(Date.now() + 3 * 86_400_000) }, isAvailable: true },
      orderBy: { startsAt: "asc" }
    });
    const property = await prisma.property.findFirstOrThrow({ where: { label: "Synthetic QA property" } });
    const template = await prisma.contractTemplate.create({ data: {
      name: `Synthetic ${crypto.randomUUID()}`, version: 1, body: "Synthetic agreement for recurrence testing."
    } });
    const contract = await prisma.contract.create({ data: {
      reference: `TEST-${crypto.randomUUID().slice(0, 30)}`, clientId: property.clientId,
      templateId: template.id, templateVersion: 1, renderedBody: template.body, status: "Active"
    } });
    const startsAt = new Date(startWindow.startsAt.getTime() + 4 * 3_600_000);
    const rule = await prisma.recurrenceRule.create({ data: {
      contractId: contract.id, propertyId: property.id, frequency: "Weekly", nextRunAt: startsAt, durationMinutes: 60
    } });
    try {
      const now = new Date(startsAt.getTime() - 86_400_000);
      await Promise.all([generateRecurringJobs(now, rule.id), generateRecurringJobs(now, rule.id)]);
      const jobs = await prisma.job.findMany({ where: { contractId: contract.id } });
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.scheduledStart).toEqual(startsAt);
    } finally {
      const jobs = await prisma.job.findMany({ where: { contractId: contract.id }, select: { id: true } });
      await prisma.realtimeOutbox.deleteMany({ where: { aggregateId: { in: jobs.map(({ id }) => id) } } });
      await prisma.job.deleteMany({ where: { contractId: contract.id } });
      await prisma.recurrenceRule.delete({ where: { id: rule.id } });
      await prisma.contract.delete({ where: { id: contract.id } });
      await prisma.contractTemplate.delete({ where: { id: template.id } });
    }
  });
});
