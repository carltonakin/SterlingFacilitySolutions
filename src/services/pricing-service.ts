import { prisma } from "../lib/prisma.js";
import { HttpError } from "../lib/http-error.js";
import type { RateMap } from "../domain/pricing.js";

const codes: Record<Exclude<keyof RateMap, "version">, string> = {
  taxPercent: "TAX_PERCENT",
  baseResidential: "BASE_RESIDENTIAL",
  baseCommercial: "BASE_COMMERCIAL",
  minimumResidential: "MINIMUM_RESIDENTIAL",
  minimumCommercial: "MINIMUM_COMMERCIAL",
  bedroom: "BEDROOM",
  bathroom: "BATHROOM",
  deepMultiplier: "DEEP_MULTIPLIER",
  constructionMultiplier: "CONSTRUCTION_MULTIPLIER",
  weeklyDiscount: "WEEKLY_DISCOUNT",
  biweeklyDiscount: "BIWEEKLY_DISCOUNT",
  monthlyDiscount: "MONTHLY_DISCOUNT",
  oven: "ADDON_OVEN",
  fridge: "ADDON_FRIDGE",
  windows: "ADDON_WINDOWS",
  carpetPerSqFt: "ADDON_CARPET_SQFT"
};

export async function getActiveRates(): Promise<RateMap> {
  const now = new Date();
  const rows = await prisma.pricingRule.findMany({
    where: {
      isActive: true,
      effectiveFrom: { lte: now },
      OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }]
    }
  });
  const byCode = new Map(rows.map((row) => [row.code, row]));
  const result: Partial<RateMap> = { version: Math.max(0, ...rows.map((row) => row.version)) };
  for (const [key, code] of Object.entries(codes) as Array<[Exclude<keyof RateMap, "version">, string]>) {
    const row = byCode.get(code);
    if (!row) throw new HttpError(503, `Pricing rule ${code} is not configured.`, "PRICING_UNAVAILABLE");
    result[key] = Number(row.amount);
  }
  return result as RateMap;
}
