import { stat } from "node:fs/promises";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { localAdminEmail, localAdminSubject } from "../src/config/local-admin.js";
import { seedWebsiteBanners } from "./seed-website-banners.js";

const prisma = new PrismaClient();

const ids = {
  adminUser: "10000000-0000-4000-8000-000000000001",
  cleanerUser: "20000000-0000-4000-8000-000000000001",
  staff: "21000000-0000-4000-8000-000000000001",
  clientUser: "30000000-0000-4000-8000-000000000001",
  client: "31000000-0000-4000-8000-000000000001",
  property: "32000000-0000-4000-8000-000000000001",
  job: "33000000-0000-4000-8000-000000000001",
  assignment: "34000000-0000-4000-8000-000000000001",
  invoice: "35000000-0000-4000-8000-000000000001",
  invoiceItem: "35100000-0000-4000-8000-000000000001"
};

async function seedIdentity() {
  const users = [
    { id: ids.adminUser, supabaseSubject: localAdminSubject, email: localAdminEmail, roles: ["Client", "Admin"] },
    { id: ids.cleanerUser, supabaseSubject: "synthetic-cleaner-subject", email: "cleaner@example.invalid", roles: ["Client", "Cleaner"] },
    { id: ids.clientUser, supabaseSubject: "synthetic-client-subject", email: "client@example.invalid", roles: ["Client"] }
  ];
  for (const user of users) {
    await prisma.user.upsert({ where: { supabaseSubject: user.supabaseSubject }, update: { email: user.email }, create: { id: user.id, supabaseSubject: user.supabaseSubject, email: user.email } });
    await prisma.userProfile.upsert({ where: { userId: user.id }, update: {}, create: { userId: user.id, firstName: "Synthetic", lastName: "Account" } });
    for (const role of user.roles) await prisma.roleAssignment.upsert({ where: { userId_role: { userId: user.id, role } }, update: {}, create: { userId: user.id, role, grantedBy: role === "Admin" ? undefined : ids.adminUser } });
  }
  await prisma.staffProfile.upsert({
    where: { userId: ids.cleanerUser },
    update: { approvalStatus: "Approved", onboardingPercent: 100 },
    create: { id: ids.staff, userId: ids.cleanerUser, employeeNumber: "SYNTH-001", approvalStatus: "Approved", onboardingPercent: 100 }
  });
  await prisma.client.upsert({
    where: { id: ids.client },
    update: { userId: ids.clientUser },
    create: { id: ids.client, userId: ids.clientUser, type: "Residential", name: "Synthetic Client", email: "client@example.invalid" }
  });
}

async function seedPublicContent() {
  const services = [
    ["commercial-office-cleaning", "Commercial & Office Cleaning", "Commercial", "Reliable routines built around your workplace.", "Recurring office, common-area, restroom, breakroom and touchpoint cleaning with documented checklists."],
    ["residential-deep-cleaning", "Residential Deep Cleaning", "Residential", "A meticulous reset for the whole home.", "Detailed kitchen, bathroom and living-area cleaning with optional appliances, windows and carpet care."],
    ["move-in-move-out", "Move-In & Move-Out Turnovers", "Turnover", "Make the next handoff feel effortless.", "Vacant-property cleaning for renters, owners, property managers and real estate teams."],
    ["specialized-add-ons", "Specialized Add-On Services", "Add-on", "Target the details that need extra attention.", "Interior ovens, refrigerators, windows and carpet steam cleaning priced as clear line items."]
  ] as const;
  for (const [slug, name, category, summary, description] of services) {
    await prisma.service.upsert({ where: { slug }, update: { name, category, summary, description, isActive: true }, create: { slug, name, category, summary, description, sortOrder: services.findIndex((service) => service[0] === slug) + 1 } });
  }
  const faqs = [
    ["Booking", "Do I need to pay when I book?", "No. A confirmed booking does not require immediate online payment authorization."],
    ["Service", "Do you bring cleaning supplies?", "Supply arrangements are confirmed with your scope of work so the team arrives prepared for the property."],
    ["Scheduling", "Can I request a different appointment time?", "Signed-in clients can submit a schedule-change request. The operations team checks staffing and confirms or declines the request."],
    ["Security", "How is property access information handled?", "Access details are restricted to authorized operations staff and cleaners assigned to the job."],
    ["Quotes", "Is the instant estimate final?", "The estimate uses the details you provide and current pricing rules. Large or complex facilities may require an on-site assessment."]
  ] as const;
  const existing = await prisma.faq.count();
  if (existing === 0) await prisma.faq.createMany({ data: faqs.map(([category, question, answer], sortOrder) => ({ category, question, answer, sortOrder })) });
}

async function seedPricing() {
  const rates = [
    ["TAX_PERCENT", "Configured sales tax", "Tax", 0],
    ["BASE_RESIDENTIAL", "Residential price per square foot", "BaseRate", 0.16],
    ["BASE_COMMERCIAL", "Commercial price per square foot", "BaseRate", 0.12],
    ["MINIMUM_RESIDENTIAL", "Residential minimum", "Minimum", 140],
    ["MINIMUM_COMMERCIAL", "Commercial minimum", "Minimum", 225],
    ["BEDROOM", "Bedroom rate", "Unit", 15],
    ["BATHROOM", "Bathroom rate", "Unit", 28],
    ["DEEP_MULTIPLIER", "Deep-clean multiplier", "Multiplier", 1.35],
    ["CONSTRUCTION_MULTIPLIER", "Post-construction multiplier", "Multiplier", 1.6],
    ["WEEKLY_DISCOUNT", "Weekly frequency discount", "Discount", 15],
    ["BIWEEKLY_DISCOUNT", "Bi-weekly frequency discount", "Discount", 10],
    ["MONTHLY_DISCOUNT", "Monthly frequency discount", "Discount", 5],
    ["ADDON_OVEN", "Inside oven", "AddOn", 45],
    ["ADDON_FRIDGE", "Inside refrigerator", "AddOn", 40],
    ["ADDON_WINDOWS", "Interior windows", "AddOn", 65],
    ["ADDON_CARPET_SQFT", "Carpet steam cleaning per square foot", "AddOn", 0.22]
  ] as const;
  for (const [code, label, ruleType, amount] of rates) {
    await prisma.pricingRule.upsert({ where: { code_version: { code, version: 1 } }, update: {}, create: { code, label, ruleType, amount, version: 1 } });
  }
}

async function seedOperations() {
  await prisma.property.upsert({ where: { id: ids.property }, update: {}, create: { id: ids.property, clientId: ids.client, label: "Synthetic QA property", address1: "100 Test Way", city: "Example", region: "MD", postalCode: "00000", latitude: 39, longitude: -76, geofenceMeters: 150 } });
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1); tomorrow.setHours(10, 0, 0, 0);
  const tomorrowEnd = new Date(tomorrow.getTime() + 2 * 60 * 60_000);
  await prisma.job.upsert({ where: { id: ids.job }, update: { scheduledStart: tomorrow, scheduledEnd: tomorrowEnd }, create: { id: ids.job, reference: "SFS-J-SYNTHETIC", clientId: ids.client, propertyId: ids.property, scheduledStart: tomorrow, scheduledEnd: tomorrowEnd, status: "Assigned" } });
  await prisma.jobAssignment.upsert({ where: { jobId_staffId: { jobId: ids.job, staffId: ids.staff } }, update: {}, create: { id: ids.assignment, jobId: ids.job, staffId: ids.staff, assignedBy: ids.adminUser, isLead: true } });
  await prisma.invoice.upsert({ where: { id: ids.invoice }, update: {}, create: { id: ids.invoice, invoiceNumber: "SFS-SYNTHETIC-001", clientId: ids.client, jobId: ids.job, issuedAt: new Date(), dueAt: new Date(Date.now() + 30 * 24 * 60 * 60_000), subtotal: 185, total: 185 } });
  await prisma.invoiceItem.upsert({ where: { id: ids.invoiceItem }, update: {}, create: { id: ids.invoiceItem, invoiceId: ids.invoice, description: "Synthetic QA cleaning service", quantity: 1, unitPrice: 185, amount: 185 } });
  await prisma.staffAvailability.deleteMany({ where: { staffId: ids.staff, startsAt: { gte: new Date() } } });
  const availability = [];
  for (let day = 1; day <= 30; day += 1) {
    const startsAt = new Date(); startsAt.setDate(startsAt.getDate() + day); startsAt.setHours(8, 0, 0, 0);
    if ([0, 6].includes(startsAt.getDay())) continue;
    const endsAt = new Date(startsAt); endsAt.setHours(17, 0, 0, 0);
    availability.push({ staffId: ids.staff, startsAt, endsAt, capacity: 1 });
  }
  await prisma.staffAvailability.createMany({ data: availability });
}

async function seedOnboarding() {
  const tasks = [
    ["SOP_ACK", "Review and acknowledge cleaning SOPs"],
    ["SAFETY_VIDEO", "Complete safety training video"],
    ["IDENTITY", "Submit identity verification"],
    ["BACKGROUND", "Submit background-check authorization"],
    ["TAX_FORMS", "Complete tax forms"],
    ["AGREEMENT", "Sign NDA and contractor or employment agreement"]
  ] as const;
  for (const [code, label] of tasks) await prisma.onboardingTask.upsert({ where: { code }, update: { label }, create: { code, label, sortOrder: tasks.findIndex((task) => task[0] === code) + 1 } });
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("Synthetic seed data is restricted to development and testing.");
  if (process.argv.includes("--website-only")) {
    await seedWebsite();
    return;
  }
  await seedIdentity();
  await seedPublicContent();
  await seedPricing();
  await seedOperations();
  await seedOnboarding();
  await seedWebsite();
}

async function seedWebsite() {
  const samples = [
    { key: "amaya", legacy: "Sample residential customer", displayName: "Amaya Vale", customerType: "Residential",
      jobTitle: "Studio coordinator", companyName: "Blue Vellum Studio", quote: "The team was punctual, professional and attentive to detail." },
    { key: "darius", legacy: "Sample office client", displayName: "Darius Fenwick", customerType: "Commercial",
      jobTitle: "Office manager", companyName: "Harbor Lattice Offices", quote: "Our office looked refreshed and ready for the workday." },
    { key: "leila", legacy: "Sample property manager", displayName: "Leila Verran", customerType: "Property management",
      jobTitle: "Property manager", companyName: "Juniper Row Property Co.", quote: "Scheduling the cleaning appointment was straightforward and convenient." }
  ] as const;
  for (const [index, sample] of samples.entries()) {
    const number = index + 1;
    const id = "60000000-0000-4000-8000-00000000000" + number;
    const portraitId = "60010000-0000-4000-8000-00000000000" + number;
    const file = sample.key + ".webp";
    const bundled = "bundled/" + file;
    const imageBytes = (await stat(path.resolve("assets", "sample-portraits", file))).size;
    const { displayName, customerType, jobTitle, companyName, quote } = sample;
    const sampleKey = "website-" + number;
    await prisma.cmsMedia.upsert({ where: { id: portraitId }, update: {}, create: {
      id: portraitId, title: displayName + " (sample portrait)", altText: "Illustrative portrait for " + displayName,
      objectPath: bundled, thumbnailPath: bundled, mimeType: "image/webp", width: 320, height: 320, imageBytes, editedBy: ids.adminUser
    } });
    await prisma.testimonial.upsert({ where: { id }, update: {}, create: {
      id, displayName, customerType, jobTitle, companyName, quote, portraitId, source: "Sample", sampleKey,
      isSample: true, rating: null, isPublished: true, approvedAt: new Date(), sortOrder: 100 + index
    } });
    // Upgrade just the previous untouched synthetic seed. Editorial changes and verified identities stay intact.
    await prisma.testimonial.updateMany({
      where: { id, sampleKey, isSample: true, editedBy: null, portraitId: null, displayName: sample.legacy, quote },
      data: { displayName, jobTitle, companyName, portraitId }
    });
  }
  await seedWebsiteBanners(prisma, ids.adminUser);
  await prisma.$transaction(async (tx) => {
    if (await tx.bookingPolicy.count()) return;
    await tx.bookingPolicy.create({ data: { id: 1 } });
    await tx.bookingHours.createMany({ data: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, openMinute: 540, endMinute: 1020, capacity: 1 })) });
    const syntheticZip = await tx.serviceArea.findFirst({ where: { postalCode: "00000" } });
    if (!syntheticZip) await tx.serviceArea.create({ data: { postalCode: "00000", community: "Synthetic booking area", status: "Available" } });
  });
}

main().finally(async () => prisma.$disconnect());
