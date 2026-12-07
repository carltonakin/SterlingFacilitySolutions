import { PrismaClient } from "@prisma/client";

declare global {
  var sterlingPrisma: PrismaClient | undefined;
}

export const prisma = globalThis.sterlingPrisma ?? new PrismaClient({
  log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"]
});

if (process.env.NODE_ENV !== "production") {
  globalThis.sterlingPrisma = prisma;
}
