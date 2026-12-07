import { HttpError } from "../lib/http-error.js";

export interface PricingInput {
  serviceType: "Residential" | "Commercial";
  squareFeet: number;
  bedrooms: number;
  bathrooms: number;
  flooringType: string;
  serviceLevel: "Standard" | "Deep Clean" | "Post-Construction";
  frequency: "One-time" | "Weekly" | "Bi-weekly" | "Monthly";
  addOns: Array<"insideOven" | "insideFridge" | "interiorWindows" | "carpetSteamCleaning">;
}

export interface RateMap {
  version: number;
  taxPercent: number;
  baseResidential: number;
  baseCommercial: number;
  minimumResidential: number;
  minimumCommercial: number;
  bedroom: number;
  bathroom: number;
  deepMultiplier: number;
  constructionMultiplier: number;
  weeklyDiscount: number;
  biweeklyDiscount: number;
  monthlyDiscount: number;
  oven: number;
  fridge: number;
  windows: number;
  carpetPerSqFt: number;
}

export interface PriceLine {
  code: string;
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
}

const money = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;

export function calculatePrice(input: PricingInput, rates: RateMap) {
  if (input.squareFeet < 100 || input.squareFeet > 250_000) {
    throw new HttpError(400, "Square footage must be between 100 and 250,000.", "INVALID_SQUARE_FOOTAGE");
  }
  const commercial = input.serviceType === "Commercial";
  const baseRate = commercial ? rates.baseCommercial : rates.baseResidential;
  const minimum = commercial ? rates.minimumCommercial : rates.minimumResidential;
  const lines: PriceLine[] = [];
  const baseAmount = money(input.squareFeet * baseRate);
  lines.push({ code: "BASE", description: `${input.serviceType} cleaning`, quantity: input.squareFeet, unitPrice: baseRate, amount: baseAmount });
  if (!commercial && input.bedrooms > 0) lines.push({ code: "BEDROOM", description: "Bedrooms", quantity: input.bedrooms, unitPrice: rates.bedroom, amount: money(input.bedrooms * rates.bedroom) });
  if (!commercial && input.bathrooms > 0) lines.push({ code: "BATHROOM", description: "Bathrooms", quantity: input.bathrooms, unitPrice: rates.bathroom, amount: money(input.bathrooms * rates.bathroom) });

  let levelMultiplier = 1;
  if (input.serviceLevel === "Deep Clean") levelMultiplier = rates.deepMultiplier;
  if (input.serviceLevel === "Post-Construction") levelMultiplier = rates.constructionMultiplier;
  const preLevel = lines.reduce((sum, line) => sum + line.amount, 0);
  if (levelMultiplier > 1) {
    lines.push({ code: "SERVICE_LEVEL", description: input.serviceLevel, quantity: 1, unitPrice: money(preLevel * (levelMultiplier - 1)), amount: money(preLevel * (levelMultiplier - 1)) });
  }

  const addOnMap = {
    insideOven: ["ADDON_OVEN", "Inside oven", 1, rates.oven],
    insideFridge: ["ADDON_FRIDGE", "Inside refrigerator", 1, rates.fridge],
    interiorWindows: ["ADDON_WINDOWS", "Interior windows", 1, rates.windows],
    carpetSteamCleaning: ["ADDON_CARPET", "Carpet steam cleaning", input.squareFeet, rates.carpetPerSqFt]
  } as const;
  for (const addOn of [...new Set(input.addOns)]) {
    const [code, description, quantity, unitPrice] = addOnMap[addOn];
    lines.push({ code, description, quantity, unitPrice, amount: money(quantity * unitPrice) });
  }

  let subtotal = money(lines.reduce((sum, line) => sum + line.amount, 0));
  if (subtotal < minimum) {
    lines.push({ code: "MINIMUM", description: "Minimum service adjustment", quantity: 1, unitPrice: money(minimum - subtotal), amount: money(minimum - subtotal) });
    subtotal = minimum;
  }
  const frequencyDiscount = {
    "One-time": 0,
    Weekly: rates.weeklyDiscount,
    "Bi-weekly": rates.biweeklyDiscount,
    Monthly: rates.monthlyDiscount
  }[input.frequency];
  const discount = money(subtotal * frequencyDiscount / 100);
  const taxable = subtotal - discount;
  const tax = money(taxable * rates.taxPercent / 100);
  return {
    lines,
    subtotal,
    discount,
    tax,
    total: money(taxable + tax),
    version: rates.version,
    requiresAssessment: commercial && input.squareFeet > 25_000
  };
}
