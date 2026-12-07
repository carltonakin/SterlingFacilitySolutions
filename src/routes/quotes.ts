import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { calculatePrice } from "../domain/pricing.js";
import { env } from "../config/env.js";
import { createReference } from "../lib/reference.js";
import { prisma } from "../lib/prisma.js";
import { getActiveRates } from "../services/pricing-service.js";
import { authenticate } from "../middleware/auth.js";
import { HttpError } from "../lib/http-error.js";
import { quotePdf } from "../services/quote-artifact.js";
import { smsPhone } from "../lib/phone.js";

export const quoteRouter = Router();
const quoteLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 20, standardHeaders: "draft-8", legacyHeaders: false });
const estimateLimiter = rateLimit({ windowMs: 60_000, limit: 45, standardHeaders: "draft-8", legacyHeaders: false });

const pricingInput = z.strictObject({
  serviceType: z.enum(["Residential", "Commercial"]),
  squareFeet: z.coerce.number().int().min(100).max(250_000),
  bedrooms: z.coerce.number().int().min(0).max(100).default(0),
  bathrooms: z.coerce.number().min(0).max(100).default(0),
  flooringType: z.string().trim().min(1).max(50),
  serviceLevel: z.enum(["Standard", "Deep Clean", "Post-Construction"]),
  frequency: z.enum(["One-time", "Weekly", "Bi-weekly", "Monthly"]),
  addOns: z.array(z.enum(["insideOven", "insideFridge", "interiorWindows", "carpetSteamCleaning"])).default([])
});

quoteRouter.post("/estimate", estimateLimiter, async (request, response) => {
  const input = pricingInput.parse(request.body);
  const price = calculatePrice(input, await getActiveRates());
  response.json({ data: { ...price, currency: env.BUSINESS_CURRENCY } });
});

const createQuoteInput = pricingInput.extend({
  contactName: z.string().trim().min(2).max(160),
  contactEmail: z.email().max(320),
  contactPhone: z.string().trim().max(40).optional(),
  smsConsent: z.boolean().default(false)
});

quoteRouter.post("/", quoteLimiter, async (request, response) => {
  const input = createQuoteInput.parse(request.body);
  const smsRecipient = input.smsConsent ? smsPhone(input.contactPhone) : undefined;
  if (input.smsConsent && !smsRecipient) {
    throw new HttpError(422, "Enter a valid phone number to receive the estimate by text.", "INVALID_SMS_PHONE");
  }
  const rates = await getActiveRates();
  const calculated = calculatePrice(input, rates);
  const reference = createReference("SFS-Q");
  const quote = await prisma.$transaction(async (tx) => {
    const record = await tx.quote.create({
      data: {
        reference,
        contactName: input.contactName,
        contactEmail: input.contactEmail.toLowerCase(),
        contactPhone: input.contactPhone,
        serviceType: input.serviceType,
        serviceLevel: input.serviceLevel,
        frequency: input.frequency,
        squareFeet: input.squareFeet,
        bedrooms: input.bedrooms,
        bathrooms: input.bathrooms,
        flooringType: input.flooringType,
        subtotal: calculated.subtotal,
        discount: calculated.discount,
        tax: calculated.tax,
        total: calculated.total,
        currency: env.BUSINESS_CURRENCY,
        priceVersion: calculated.version,
        pricingSnapshot: JSON.stringify(rates),
        requiresAssessment: calculated.requiresAssessment,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000)
      }
    });
    await tx.quoteItem.createMany({ data: calculated.lines.map((line, sortOrder) => ({ quoteId: record.id, ...line, sortOrder })) });
    const lead = await tx.lead.create({ data: { quoteId: record.id, name: input.contactName, email: input.contactEmail.toLowerCase(), phone: input.contactPhone } });
    await tx.leadStageHistory.create({ data: { leadId: lead.id, toStage: "New Quote", changedBy: record.id } });
    const estimateNotice = {
      eventType: "QuoteCreated",
      aggregateType: "Quote",
      aggregateId: record.id,
      payload: JSON.stringify({ reference, total: calculated.total, currency: env.BUSINESS_CURRENCY })
    };
    await tx.notificationOutbox.createMany({
      data: [
        { ...estimateNotice, channel: "email", recipient: record.contactEmail },
        ...(smsRecipient ? [{ ...estimateNotice, channel: "sms", recipient: smsRecipient }] : []),
        {
          eventType: "QuotePdfRequested",
          aggregateType: "Quote",
          aggregateId: record.id,
          channel: "storage",
          recipient: "private-bucket",
          payload: "{}"
        }
      ]
    });
    return record;
  });
  response.status(201).json({ data: { id: quote.id, reference, ...calculated, currency: quote.currency, expiresAt: quote.expiresAt } });
});

quoteRouter.get("/:reference/pdf", authenticate, async (request, response) => {
  const reference = z.string().min(5).max(40).parse(request.params.reference);
  const quote = await prisma.quote.findUnique({ where: { reference } });
  if (!quote) throw new HttpError(404, "Quote not found.", "NOT_FOUND");
  const isAdmin = request.auth!.roles.includes("Admin");
  if (!isAdmin && quote.contactEmail.toLowerCase() !== request.auth!.email.toLowerCase()) {
    throw new HttpError(403, "You cannot access this quote.", "FORBIDDEN");
  }
  const pdf = await quotePdf(quote.id);
  response.setHeader("Cache-Control", "private, no-store");
  response.setHeader("Content-Type", "application/pdf");
  response.setHeader("Content-Disposition", `attachment; filename="${quote.reference}.pdf"`);
  response.send(pdf);
});
