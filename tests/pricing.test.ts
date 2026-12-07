import { describe, expect, it } from "vitest";
import { calculatePrice, type RateMap } from "../src/domain/pricing.js";

const rates: RateMap = {
  version: 3,
  taxPercent: 6,
  baseResidential: .16,
  baseCommercial: .12,
  minimumResidential: 140,
  minimumCommercial: 225,
  bedroom: 15,
  bathroom: 28,
  deepMultiplier: 1.35,
  constructionMultiplier: 1.6,
  weeklyDiscount: 15,
  biweeklyDiscount: 10,
  monthlyDiscount: 5,
  oven: 45,
  fridge: 40,
  windows: 65,
  carpetPerSqFt: .22
};

describe("server-authoritative pricing", () => {
  it("calculates a residential deep clean with an add-on, discount and tax", () => {
    const result = calculatePrice({ serviceType: "Residential", squareFeet: 1_000, bedrooms: 2, bathrooms: 1.5, flooringType: "Mixed", serviceLevel: "Deep Clean", frequency: "Bi-weekly", addOns: ["insideOven"] }, rates);
    expect(result.subtotal).toBe(358.2);
    expect(result.discount).toBe(35.82);
    expect(result.tax).toBe(19.34);
    expect(result.total).toBe(341.72);
    expect(result.version).toBe(3);
  });

  it("applies a minimum service adjustment", () => {
    const result = calculatePrice({ serviceType: "Residential", squareFeet: 100, bedrooms: 0, bathrooms: 0, flooringType: "Tile", serviceLevel: "Standard", frequency: "One-time", addOns: [] }, rates);
    expect(result.subtotal).toBe(140);
    expect(result.lines.at(-1)?.code).toBe("MINIMUM");
  });

  it("flags large commercial work for manual assessment", () => {
    const result = calculatePrice({ serviceType: "Commercial", squareFeet: 30_000, bedrooms: 0, bathrooms: 0, flooringType: "Concrete", serviceLevel: "Standard", frequency: "Monthly", addOns: [] }, rates);
    expect(result.requiresAssessment).toBe(true);
  });
});
