import { prisma } from "../lib/prisma.js";
import { env } from "../config/env.js";
import { createQuotePdf } from "./pdf-service.js";
import { privateSupabase } from "./supabase-service.js";

export async function quotePdf(quoteId: string) {
  const [quote, items] = await Promise.all([
    prisma.quote.findUniqueOrThrow({ where: { id: quoteId } }),
    prisma.quoteItem.findMany({ where: { quoteId }, orderBy: { sortOrder: "asc" } })
  ]);
  return createQuotePdf(quote, items);
}

export async function storeQuotePdf(quoteId: string) {
  const pdf = await quotePdf(quoteId);
  const { error } = await privateSupabase().storage.from(env.SUPABASE_STORAGE_BUCKET)
    .upload(`quotes/${quoteId}.pdf`, pdf, { contentType: "application/pdf", upsert: true });
  if (error) throw new Error("Quote storage rejected the request.");
}
