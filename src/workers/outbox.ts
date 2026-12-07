import { prisma } from "../lib/prisma.js";
import { drainOutbox } from "../services/outbox-service.js";
import { generateRecurringJobs } from "../services/recurrence-service.js";
import { redactExpiredCoordinates } from "../services/location-service.js";

try {
  await redactExpiredCoordinates();
  await generateRecurringJobs();
  await drainOutbox();
} finally {
  await prisma.$disconnect();
}
