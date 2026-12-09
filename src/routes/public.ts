import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { hashIp } from "../lib/audit.js";
import { env, integrations } from "../config/env.js";
import { fetchGoogleReviews } from "../services/google-reviews.js";
import { publicPortfolioRouter } from "./portfolio.js";
import { serviceAreaForPostal } from "../services/service-area.js";
import { publicCmsRouter } from "./cms.js";
import { portalAdminAvailable } from "../services/portal-admin-auth.js";

export const publicRouter = Router();
publicRouter.use("/portfolio", publicPortfolioRouter);
publicRouter.use("/cms", publicCmsRouter);

publicRouter.get("/config", async (_request, response) => {
  response.json({
    business: {
      name: env.BUSINESS_NAME,
      phone: env.BUSINESS_PHONE ?? null,
      email: env.BUSINESS_EMAIL ?? null,
      address: env.BUSINESS_ADDRESS ?? null,
      hours: env.BUSINESS_HOURS ?? null,
      timezone: env.BUSINESS_TIMEZONE,
      currency: env.BUSINESS_CURRENCY
    },
    integrations: {
      authentication: integrations.supabase || (env.NODE_ENV === "production" && await portalAdminAvailable()),
      reviews: integrations.googleReviews,
      maps: integrations.maps
    }
  });
});

publicRouter.get("/services", async (_request, response) => {
  const services = await prisma.service.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }] });
  response.json({ data: services });
});

publicRouter.get("/faqs", async (request, response) => {
  const search = typeof request.query.q === "string" ? request.query.q.trim() : "";
  const faqs = await prisma.faq.findMany({
    where: { isActive: true, NOT: { question: "Is the instant estimate final?" }, ...(search ? { OR: [{ question: { contains: search } }, { answer: { contains: search } }] } : {}) },
    orderBy: [{ sortOrder: "asc" }, { question: "asc" }]
  });
  response.json({ data: faqs });
});

publicRouter.get("/testimonials", async (_request, response) => {
  const testimonials = await prisma.testimonial.findMany({
    where: { isPublished: true, approvedAt: { not: null } },
    select: {
      id: true, displayName: true, quote: true, source: true, customerType: true, rating: true, isSample: true,
      jobTitle: true, companyName: true,
      portrait: { select: { id: true, altText: true, isArchived: true } }
    },
    orderBy: [{ sortOrder: "asc" }, { approvedAt: "desc" }],
    take: 12
  });
  response.json({ data: testimonials.map(({ portrait, ...row }) => ({
    ...row, portrait: portrait && !portrait.isArchived ? { id: portrait.id, altText: portrait.altText } : null
  })), reviewsIntegrationConfigured: integrations.googleReviews });
});

const reviewLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 8, standardHeaders: "draft-8", legacyHeaders: false });
publicRouter.get("/google-reviews", reviewLimiter, async (_request, response) => {
  response.json({ data: await fetchGoogleReviews() });
});

publicRouter.get("/service-areas/check", async (request, response) => {
  const query = z.object({ q: z.string().trim().min(2).max(160) }).parse(request.query);
  const now = new Date();
  const exactArea = await serviceAreaForPostal(query.q);
  const area = exactArea ?? await prisma.serviceArea.findFirst({
    where: {
      community: { contains: query.q },
      effectiveFrom: { lte: now },
      AND: [{ OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] }]
    },
    orderBy: { createdAt: "desc" }
  });
  response.json({
    available: area?.status === "Available",
    status: area?.status ?? "Unlisted",
    community: area?.community ?? null,
    travelFee: area ? Number(area.travelFee) : null,
    message: area?.status === "Available"
      ? `Great news—${area.community} is in our current service area.`
      : area?.status === "Waitlist"
        ? `${area.community} is on our service waitlist. Contact us and we will follow up.`
        : "This area is not currently listed. Send us a note and we’ll confirm availability."
  });
});

const contactLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 5, standardHeaders: "draft-8", legacyHeaders: false });
const contactSchema = z.object({
  name: z.string().trim().min(2).max(160),
  email: z.email().max(320),
  phone: z.string().trim().max(40).optional(),
  message: z.string().trim().min(10).max(4000),
  consent: z.literal(true),
  website: z.string().max(0).optional()
});

publicRouter.post("/contact", contactLimiter, async (request, response) => {
  const input = contactSchema.parse(request.body);
  const submission = await prisma.contactSubmission.create({
    data: {
      name: input.name,
      email: input.email.toLowerCase(),
      phone: input.phone,
      message: input.message,
      consent: input.consent,
      ipHash: hashIp(request.ip)
    }
  });
  response.status(201).json({ data: { id: submission.id, status: submission.status }, message: "Thanks—your message has been received." });
});

const staffApplicationSchema = z.object({
  name: z.string().trim().min(2).max(200),
  email: z.email().max(320),
  phone: z.string().trim().max(40).optional(),
  experience: z.string().trim().max(2000).optional()
});

publicRouter.post("/staff-applications", contactLimiter, async (request, response) => {
  const input = staffApplicationSchema.parse(request.body);
  const application = await prisma.staffApplication.create({ data: { ...input, email: input.email.toLowerCase() } });
  response.status(201).json({ data: { id: application.id, status: application.status } });
});
