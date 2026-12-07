import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma.js";

export function postalCode(value: string) {
  const input = value.trim().toUpperCase();
  return /^\d{5}-\d{4}$/.test(input) ? input.slice(0, 5) : input;
}

export function serviceAreaForPostal(value: string, db: Prisma.TransactionClient = prisma) {
  const now = new Date();
  return db.serviceArea.findFirst({
    where: { postalCode: postalCode(value), effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }] },
    orderBy: [{ effectiveFrom: "desc" }, { createdAt: "desc" }]
  });
}
