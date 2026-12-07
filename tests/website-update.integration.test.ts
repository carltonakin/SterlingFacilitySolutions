import { readFile } from "node:fs/promises";
import { jwtVerify, SignJWT } from "jose";
import sharp from "sharp";
import request from "supertest";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { prisma } from "../src/lib/prisma.js";
import { addDays, businessDay, businessInstant } from "../src/services/online-schedule.js";
import { processNotification, sendNotification } from "../src/services/outbox-service.js";

const files = vi.hoisted(() => new Map<string, Uint8Array>());
vi.mock("../src/services/supabase-service.js", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/services/supabase-service.js")>(),
  privateSupabase: () => ({ storage: { from: () => ({
    upload: async (path: string, data: Uint8Array) => { files.set(path, new Uint8Array(data)); return { error: null }; },
    download: async (path: string) => {
      const bytes = files.get(path);
      return bytes ? { data: new Blob([new Uint8Array(bytes)]), error: null } : { data: null, error: "missing" };
    },
    remove: async (paths: string[]) => { paths.forEach((path) => files.delete(path)); }
  }) } })
}));

const adminTestPhone = "+12025550189";
vi.mock("../src/config/env.js", async (importOriginal) => {
  const config = await importOriginal<typeof import("../src/config/env.js")>();
  return {
    ...config,
    twilioSender: "+12025550180",
    env: { ...config.env, SMS_PROVIDER: "twilio", ADMIN_SMS_RECIPIENTS: ["+12025550189"], TWILIO_ACCOUNT_SID: "AC" + "1".repeat(32), TWILIO_AUTH_TOKEN: "synthetic-token" },
    integrations: { ...config.integrations, sms: true, adminSms: true }
  };
});

const key = crypto.getRandomValues(new Uint8Array(32));
const app = createApp({ identityVerifier: async (token) => (await jwtVerify(token, key, { algorithms: ["HS256"] })).payload });
const bearer = { type: "bearer" as const };
const users: string[] = [];
const staffIds: string[] = [];

async function identity(role: "Admin" | "Client") {
  const sub = crypto.randomUUID();
  const email = "website-test-" + sub + "@example.invalid";
  const user = await prisma.user.create({ data: { email, supabaseSubject: sub } });
  users.push(user.id);
  await prisma.roleAssignment.create({ data: { userId: user.id, role } });
  return { user, token: await new SignJWT({ email }).setProtectedHeader({ alg: "HS256" }).setSubject(sub).setExpirationTime("10m").sign(key) };
}

afterAll(async () => {
  await prisma.staffAvailability.deleteMany({ where: { staffId: { in: staffIds } } });
  await prisma.staffProfile.deleteMany({ where: { id: { in: staffIds } } });
  await prisma.auditLog.deleteMany({ where: { actorUserId: { in: users } } });
  await prisma.roleAssignment.deleteMany({ where: { userId: { in: users } } });
  await prisma.userProfile.deleteMany({ where: { userId: { in: users } } });
  await prisma.user.deleteMany({ where: { id: { in: users } } });
  await prisma.$disconnect();
}, 40_000);

describe("website and editorial publishing", () => {
  it("removes public estimating and retains booking entry points and labeled feedback", async () => {
    const home = await request(app).get("/");
    expect(home.status).toBe(200);
    expect(home.text).not.toMatch(/id="(?:service-area|estimate|area-form|estimate-form)"|href="[^"]*#(?:service-area|estimate)"/i);
    expect(home.text).toContain('href="/book">Book Online');
    expect((await request(app).get("/book")).text).toContain('id="appointment-days"');
    const service = await request(app).get("/services/commercial-office-cleaning");
    expect(service.text).toContain('/book?service=commercial-office-cleaning');
    const feedback = await request(app).get("/api/public/testimonials");
    const example = feedback.body.data.find(({ displayName }: { displayName: string }) => displayName === "Amaya Vale");
    expect(example).toMatchObject({ isSample: true, rating: null, jobTitle: "Studio coordinator", companyName: "Blue Vellum Studio",
      portrait: { altText: "Illustrative portrait for Amaya Vale" } });
    const portrait = await request(app).get("/api/public/cms/media/" + example.portrait.id + "?size=small");
    expect(portrait.headers["content-type"]).toBe("image/webp");
  });

  it("stores multimedia privately and publishes only approved slide and testimonial media", { timeout: 60_000 }, async () => {
    const admin = await identity("Admin");
    const customer = await identity("Client");
    const base = "/api/admin/cms";
    const slug = "multimedia-" + crypto.randomUUID();
    const ids: string[] = [];
    const entries: string[] = [];
    let testimonial: string | undefined;
    const upload = async (label: string, type: string, bytes: Buffer) => {
      const asset = await request(app).post(base + "/media").auth(admin.token, bearer).send({ title: label, altText: "" });
      expect(asset.status).toBe(201);
      const id = asset.body.data.id as string;
      ids.push(id);
      const route = base + "/media/" + id + "/asset";
      expect((await request(app).put(route).auth(customer.token, bearer).type(type).send(bytes)).status).toBe(403);
      const saved = await request(app).put(route).auth(admin.token, bearer).type(type).send(bytes);
      expect(saved.status).toBe(200);
      expect((await request(app).get("/api/public/cms/media/" + id)).status).toBe(404);
      return saved.body.data;
    };
    const publish = (row: { id: string; version: number }, action = "Publish") =>
      request(app).post(base + "/entries/" + row.id + "/publication").auth(admin.token, bearer).send({ action, version: row.version });
    try {
      const bytes = await readFile("tests/fixtures/media/silent-h264.mp4");
      const clip = await upload("Synthetic MP4 for " + slug, "video/mp4", bytes);
      expect(clip).toMatchObject({ durationMs: 1000, mimeType: "video/mp4", hasAudio: false });
      const webm = await upload("Synthetic WebM for " + slug, "video/webm", await readFile("tests/fixtures/media/silent-vp9.webm"));
      expect(webm).toMatchObject({ mimeType: "video/webm", width: 160, height: 90 });
      const png = await sharp({ create: { width: 160, height: 120, channels: 3, background: "#28607b" } }).png().toBuffer();
      const poster = await upload("Synthetic poster for " + slug, "image/png", png);
      const captions = await upload("Synthetic captions for " + slug, "text/vtt", Buffer.from("WEBVTT\n\n00:00.000 --> 00:00.900\nSample caption\n"));
      const videoDraft = {
        title: "Media sample", slug, mediaType: "Video", mediaAssetId: clip.id, posterAssetId: poster.id, captionsAssetId: captions.id,
        headline: "Synthetic clip", altText: "Solid blue test clip", videoAdvance: "Timeout", durationMs: 8000,
        transitionEffect: "zoom", sortOrder: 0, isActive: true
      };
      const saved = await request(app).post(base + "/entries").auth(admin.token, bearer).send({ kind: "Slide", content: videoDraft });
      expect(saved.status).toBe(201);
      entries.push(saved.body.data.id);
      const first = await publish(saved.body.data);
      expect(first.status).toBe(200);
      const image = await request(app).post(base + "/entries").auth(admin.token, bearer).send({ kind: "Slide", content: {
        title: "Image before video", slug: slug + "-image", mediaAssetId: poster.id, headline: "Still image", altText: "Blue backdrop", sortOrder: 50
      } });
      expect(image.status).toBe(201);
      entries.push(image.body.data.id);
      expect((await publish(image.body.data)).status).toBe(200);
      const home = await request(app).get("/api/public/cms/home");
      const visible = home.body.data.slides.filter((slide: { id: string }) => entries.includes(slide.id));
      expect(visible.map(({ id }: { id: string }) => id)).toEqual(entries);
      expect(visible[0]).toMatchObject({ mediaType: "Video", posterAssetId: poster.id, durationMs: 8000, transitionEffect: "zoom" });
      const videoRange = await request(app).get("/api/public/cms/media/" + clip.id).set("Range", "bytes=0-79");
      expect(videoRange.status).toBe(206);
      expect(videoRange.headers["content-range"]).toBe("bytes 0-79/" + bytes.length);
      expect((await publish(first.body.data, "Unpublish")).status).toBe(200);
      expect((await request(app).get("/api/public/cms/media/" + clip.id)).status).toBe(404);
      // A portrait referenced exclusively by a draft remains private.
      const portrait = await upload("Synthetic portrait for " + slug, "image/png", png);
      const dto = { displayName: "Synthetic editor fixture", companyName: "Synthetic Company", jobTitle: "Coordinator", quote: "Illustrative feedback from a test fixture.",
        portraitId: portrait.id, customerType: null, rating: null, isSample: true, isPublished: false, sortOrder: 0 };
      const feedback = await request(app).post(base + "/feedback").auth(admin.token, bearer).send(dto);
      expect(feedback.status).toBe(201);
      testimonial = feedback.body.data.id as string;
      expect((await request(app).get("/api/public/cms/media/" + portrait.id)).status).toBe(404);
      expect((await request(app).put(base + "/feedback/" + testimonial).auth(admin.token, bearer).send({ ...dto, isPublished: true })).status).toBe(200);
      expect((await request(app).get("/api/public/cms/media/" + portrait.id)).status).toBe(200);
      const list = await request(app).get("/api/public/testimonials");
      expect(list.body.data).toContainEqual(expect.objectContaining({ id: testimonial, companyName: dto.companyName, jobTitle: dto.jobTitle }));
    } finally {
      if (testimonial) await prisma.testimonial.deleteMany({ where: { id: testimonial } });
      await prisma.cmsMediaReference.deleteMany({ where: { entryId: { in: entries } } });
      await prisma.cmsRevision.deleteMany({ where: { entryId: { in: entries } } });
      await prisma.cmsEntry.deleteMany({ where: { id: { in: entries } } });
      await prisma.cmsMedia.deleteMany({ where: { id: { in: ids } } });
      files.clear();
    }
  });

  it("publishes drafts and slides through protected endpoints, preserves redirects and keeps private media gated", async () => {
    const { token } = await identity("Admin");
    const other = await identity("Client");
    const prefix = "/api/admin/cms";
    const slug = "test-website-" + crypto.randomUUID();
    const entries: string[] = [];
    let mediaId: string | undefined;
    const makeEntry = (kind: string, content: object) => request(app).post(prefix + "/entries").auth(token, bearer).send({ kind, content });
    const publish = (row: { id: string; version: number }, action = "Publish") =>
      request(app).post(prefix + "/entries/" + row.id + "/publication").auth(token, bearer).send({ action, version: row.version });
    try {
      expect((await request(app).post(prefix + "/entries").send({})).status).toBe(401);
      expect((await request(app).post(prefix + "/entries").auth(other.token, bearer).send({})).status).toBe(403);
      const created = await request(app).post(prefix + "/media").auth(token, bearer).send({ title: slug, altText: "Synthetic image" });
      expect(created.status).toBe(201);
      mediaId = created.body.data.id as string;
      const adminImage = prefix + "/media/" + mediaId + "/image";
      const publicImage = "/api/public/cms/media/" + mediaId;
      const png = await sharp({ create: { width: 160, height: 120, channels: 3, background: "#28607b" } }).png().toBuffer();
      const mislabeled = await request(app).put(adminImage).auth(token, bearer).type("image/jpeg").send(png);
      expect(mislabeled.status).toBe(422);
      const uploaded = await request(app).put(adminImage).auth(token, bearer).type("image/png").send(png);
      expect(uploaded.status).toBe(200);
      expect(uploaded.body.data).toMatchObject({ width: 160, height: 120, mimeType: "image/webp" });
      expect((await request(app).get(publicImage)).status).toBe(404);
      expect((await request(app).get(adminImage).auth(token, bearer)).headers["content-type"]).toBe("image/webp");

      const pageContent = { title: "Synthetic service guide", slug, seoTitle: "Synthetic SEO", showInNav: true, blocks: [
        { type: "Text", text: "<script>editor content</script>" },
        { type: "Image", mediaId, altText: "Synthetic crop" }
      ] };
      const draft = await makeEntry("Page", pageContent);
      expect(draft.status).toBe(201);
      entries.push(draft.body.data.id);
      expect((await request(app).get("/pages/" + slug)).status).toBe(404);
      expect((await request(app).get(prefix + "/entries/" + draft.body.data.id + "/preview").auth(other.token, bearer)).status).toBe(403);
      expect((await makeEntry("Page", { ...pageContent, slug: slug + "-unsafe", blocks: [{ type: "Button", label: "Invalid", url: "javascript:alert(1)" }] })).status).toBe(400);
      const page = await publish(draft.body.data);
      expect(page.status).toBe(200);
      const site = await request(app).get("/pages/" + slug);
      expect(site.text).toContain("&lt;script&gt;editor content&lt;/script&gt;");
      expect(site.text).toContain("Synthetic SEO");
      expect((await request(app).get(publicImage)).status).toBe(200);
      expect((await request(app).patch(prefix + "/media/" + mediaId).auth(token, bearer).send({ title: slug, altText: "", isArchived: true })).status).toBe(409);

      const edited = await request(app).put(prefix + "/entries/" + page.body.data.id).auth(token, bearer)
        .send({ content: { ...pageContent, slug: slug + "-new" }, version: page.body.data.version });
      expect(edited.status).toBe(200);
      expect((await request(app).get("/pages/" + slug + "-new")).status).toBe(404);
      const updated = await publish(edited.body.data);
      expect(updated.status).toBe(200);
      const redirect = await request(app).get("/pages/" + slug);
      expect(redirect.headers.location).toBe("/pages/" + slug + "-new");

      const template = await makeEntry("Template", { title: "Synthetic template", slug, blocks: [{ type: "Heading", text: "Reusable heading" }] });
      expect(template.status).toBe(201);
      entries.push(template.body.data.id);
      const copy = await request(app).post(prefix + "/entries/" + template.body.data.id + "/copy").auth(token, bearer)
        .send({ slug, title: "Synthetic Post", createPost: true });
      expect(copy.status).toBe(201);
      entries.push(copy.body.data.id);
      expect((await request(app).get("/posts/" + slug)).status).toBe(404);
      expect((await publish(copy.body.data)).status).toBe(200);
      expect((await request(app).get("/posts/" + slug)).text).toContain("Reusable heading");

      const slide = await makeEntry("Slide", { title: "Synthetic slide", slug, imageId: mediaId, mobileImageId: mediaId,
        altText: "Synthetic banner image", headline: "Book your cleaning", cta: { label: "Book Online", url: "/book" }, sortOrder: 0, isActive: true });
      expect(slide.status).toBe(201);
      entries.push(slide.body.data.id);
      expect((await publish(slide.body.data)).status).toBe(200);
      const home = await request(app).get("/api/public/cms/home");
      expect(home.body.data.slides).toContainEqual(expect.objectContaining({ id: slide.body.data.id, mobileImageId: mediaId, sortOrder: 0 }));
      expect(home.body.data.navigation).toContainEqual({ title: pageContent.title, url: "/pages/" + slug + "-new" });
      const oldDraft = await publish(updated.body.data, "Unpublish");
      expect(oldDraft.status).toBe(200);
      expect((await request(app).get("/pages/" + slug)).status).toBe(404);
    } finally {
      const where = { entryId: { in: entries } };
      await prisma.cmsMediaReference.deleteMany({ where });
      await prisma.cmsRevision.deleteMany({ where });
      await prisma.cmsRoute.deleteMany({ where });
      await prisma.cmsEntry.deleteMany({ where: { id: { in: entries } } });
      if (mediaId) await prisma.cmsMedia.deleteMany({ where: { id: mediaId } });
      files.clear();
    }
  });
});

describe("guest booking, dispatch and durable SMS", () => {
  it("persists one booking through replay and capacity conflicts, then reschedules and cancels with SMS retry", { timeout: 60_000 }, async () => {
    const admin = await identity("Admin");
    const other = await identity("Client");
    const service = await prisma.service.findFirstOrThrow({ where: { slug: "residential-deep-cleaning", isActive: true } });
    const email = "booking-" + crypto.randomUUID() + "@example.invalid";
    const day = addDays(businessDay(new Date()), 63);
    const weekday = new Date(day + "T12:00:00Z").getUTCDay();
    const monday = addDays(day, (8 - weekday) % 7);
    const tuesday = addDays(monday, 1);
    const staffUser = await identity("Client");
    const staff = await prisma.staffProfile.create({ data: { userId: staffUser.user.id, employeeNumber: "TEST-" + crypto.randomUUID().slice(0, 15), approvalStatus: "Approved" } });
    staffIds.push(staff.id);
    const coverage = await prisma.serviceArea.create({ data: { postalCode: "00993", community: "Synthetic online-booking fixture", status: "Available" } });
    const held: string[] = [];
    const eventIds: string[] = [];
    try {
      await prisma.staffAvailability.createMany({ data: [monday, tuesday].map((date) => ({
        staffId: staff.id, startsAt: businessInstant(date, 540)!, endsAt: businessInstant(date, 1020)!, capacity: 1
      })) });
      const api = "/api/bookings/online";
      const times = () => request(app).get(api + "/availability").query({ serviceId: service.id, from: monday, to: tuesday });
      const availability = await times();
      expect(availability.status).toBe(200);
      const start = availability.body.data.days[monday][0].start as string;
      const newStart = availability.body.data.days[tuesday][0].start as string;
      const booking = { serviceId: service.id, appointmentDate: monday, scheduledStart: start, idempotencyKey: crypto.randomUUID(),
        contactName: "Synthetic Guest", contactEmail: email, contactPhone: "+12025550169",
        property: { address1: "17 Test Lane", city: "Test City", region: "MD", postalCode: coverage.postalCode }, notes: "Synthetic private details" };
      const submit = (input: object) => request(app).post(api).send(input);
      const blackout = "/api/admin/online-bookings/blackouts/" + tuesday;
      expect((await request(app).put(blackout).auth(admin.token, bearer).send({ closed: true, reason: "Synthetic blackout" })).status).toBe(204);
      expect((await times()).body.data.days[tuesday]).toBeUndefined();
      expect((await submit({ ...booking, appointmentDate: tuesday, scheduledStart: newStart })).status).toBe(409);
      expect((await request(app).put(blackout).auth(admin.token, bearer).send({ closed: false })).status).toBe(204);
      const [one, two] = await Promise.all([submit(booking), submit({ ...booking, idempotencyKey: crypto.randomUUID() })]);
      expect([one.status, two.status].sort()).toEqual([201, 409]);
      const winner = one.status === 201 ? one : two;
      const row = await prisma.booking.findUniqueOrThrow({ where: { reference: winner.body.data.reference } });
      held.push(row.id);
      expect(row.quoteId).toBeNull();
      expect(row.status).toBe("Pending Confirmation");
      const replayKey = row.idempotencyKey.slice("online:".length);
      const replay = await submit({ ...booking, idempotencyKey: replayKey });
      expect(replay.status).toBe(200);
      expect(replay.body.idempotentReplay).toBe(true);
      expect((await submit({ ...booking, idempotencyKey: replayKey, contactName: "Other guest" })).status).toBe(409);
      const notifications = await prisma.notificationOutbox.findMany({ where: { aggregateId: row.id, channel: "sms" } });
      eventIds.push(...notifications.map(({ id }) => id));
      expect(notifications).toHaveLength(1);
      const event = notifications[0]!;
      expect(event.recipient).toBe(adminTestPhone);
      expect(event.payload).not.toContain(booking.property.address1);
      expect(event.payload).not.toContain(email);
      const path = "/api/admin/online-bookings/" + row.id;
      expect((await request(app).get(path).auth(other.token, bearer)).status).toBe(403);
      expect((await request(app).post(path + "/action").auth(admin.token, bearer).send({ action: "Confirm" })).body.data.status).toBe("Confirmed");
      const unavailable = await times();
      expect(unavailable.body.data.days[monday].some(({ start: time }: { start: string }) => time === start)).toBe(false);
      expect((await request(app).post(path + "/action").auth(admin.token, bearer)
        .send({ action: "Reschedule", day: tuesday, scheduledStart: newStart, reason: "Synthetic schedule change" })).status).toBe(200);
      expect((await times()).body.data.days[monday][0].start).toBe(start);
      expect((await request(app).post(path + "/action").auth(admin.token, bearer)
        .send({ action: "Cancel", reason: "Synthetic cancellation" })).body.data.status).toBe("Cancelled");
      const provider = vi.fn(async () => new Response("{}", { status: 429 }));
      await processNotification(event, (notice) => sendNotification(notice, provider));
      const retry = await prisma.notificationOutbox.findUniqueOrThrow({ where: { id: event.id } });
      expect(retry).toMatchObject({ status: "Retry", attempts: 1 });
      const terminal = vi.fn(async () => new Response("{}", { status: 400 }));
      await processNotification(retry, (notice) => sendNotification(notice, terminal), new Date(retry.nextAttemptAt.getTime() + 1));
      const failed = await prisma.notificationOutbox.findUniqueOrThrow({ where: { id: event.id } });
      expect(failed.status).toBe("Failed");
      expect((await prisma.booking.findUniqueOrThrow({ where: { id: row.id } })).status).toBe("Cancelled");
      const retryRoute = "/api/admin/notifications/" + event.id + "/retry";
      expect((await request(app).post(retryRoute).auth(other.token, bearer).send({})).status).toBe(403);
      expect((await request(app).post(retryRoute).auth(admin.token, bearer).send({})).status).toBe(202);
      const queued = await prisma.notificationOutbox.findUniqueOrThrow({ where: { id: event.id } });
      const sid = "SM" + "1".repeat(32);
      const success = vi.fn<typeof fetch>(async (_input, init) => {
        const body = init?.body as URLSearchParams;
        expect(body.get("To")).toBe(adminTestPhone);
        expect(body.get("Body")).toContain(row.reference);
        expect(body.get("Body")).toContain(service.name);
        expect(body.get("Body")).toContain("booking=" + row.id);
        expect(body.get("Body")).not.toContain(email);
        return Response.json({ sid });
      });
      await Promise.all([
        processNotification(queued, (notice) => sendNotification(notice, success)),
        processNotification(queued, (notice) => sendNotification(notice, success))
      ]);
      expect(success).toHaveBeenCalledTimes(1);
      expect(await prisma.notificationOutbox.findUniqueOrThrow({ where: { id: event.id } }))
        .toMatchObject({ status: "Accepted", providerId: sid, attempts: 3, manualRetries: 1 });
    } finally {
      await prisma.bookingBlackout.deleteMany({ where: { day: tuesday, reason: "Synthetic blackout" } });
      const bookings = await prisma.booking.findMany({ where: { contactEmail: email }, select: { id: true, clientId: true, propertyId: true } });
      const ids = [...new Set([...held, ...bookings.map(({ id }) => id)])];
      const jobs = await prisma.job.findMany({ where: { bookingId: { in: ids } } });
      const jobIds = jobs.map(({ id }) => id);
      await prisma.communicationLog.deleteMany({ where: { subject: "OnlineBookingCreated", bodySummary: { in: eventIds } } });
      await prisma.notificationOutbox.deleteMany({ where: { aggregateType: "Booking", aggregateId: { in: ids } } });
      await prisma.realtimeOutbox.deleteMany({ where: { aggregateId: { in: jobIds } } });
      await prisma.jobStatusHistory.deleteMany({ where: { jobId: { in: jobIds } } });
      await prisma.job.deleteMany({ where: { id: { in: jobIds } } });
      await prisma.booking.deleteMany({ where: { id: { in: ids } } });
      await prisma.property.deleteMany({ where: { id: { in: bookings.flatMap(({ propertyId }) => propertyId ? [propertyId] : []) } } });
      await prisma.client.deleteMany({ where: { email } });
      await prisma.serviceArea.deleteMany({ where: { id: coverage.id } });
    }
  });
});
