import { z } from "zod";
import { env, integrations } from "../config/env.js";
import { HttpError } from "../lib/http-error.js";

const safeLink = z.url().refine((value) => new URL(value).protocol === "https:");
const authorPhoto = safeLink.refine((value) => /(?:^|\.)(googleusercontent\.com|gstatic\.com)$/.test(new URL(value).hostname));
const reviewSchema = z.object({
  rating: z.number().min(1).max(5),
  text: z.object({ text: z.string(), languageCode: z.string().optional() }).optional(),
  originalText: z.object({ languageCode: z.string().optional() }).optional(),
  authorAttribution: z.object({
    displayName: z.string().min(1), uri: safeLink.optional(), photoUri: authorPhoto.optional().catch(undefined)
  }),
  googleMapsUri: safeLink,
  publishTime: z.iso.datetime().optional(),
  visitDate: z.object({ year: z.number().int().min(1).max(9999), month: z.number().int().min(1).max(12) }).optional()
});
const placeSchema = z.object({
  reviews: z.array(z.unknown()).optional(),
  googleMapsUri: safeLink.optional(),
  attributions: z.array(z.object({ provider: z.string(), providerUri: safeLink.optional() })).optional()
});

export async function fetchGoogleReviews() {
  if (!integrations.googleReviews) throw new HttpError(503, "Google reviews are unavailable.", "REVIEWS_UNAVAILABLE");
  // Fetch only on explicit request and do not store the provider's review content.
  const url = new URL(`https://places.googleapis.com/v1/places/${encodeURIComponent(env.GOOGLE_REVIEWS_CONFIGURATION!)}`);
  let parsed;
  try {
    const result = await fetch(url, {
      headers: {
        "X-Goog-Api-Key": env.GOOGLE_PLACES_API_KEY!,
        "X-Goog-FieldMask": "reviews,googleMapsUri,attributions"
      },
      signal: AbortSignal.timeout(7000)
    });
    if (!result.ok) throw new Error("Places rejected the request.");
    parsed = placeSchema.parse(await result.json());
  } catch {
    throw new HttpError(502, "Google reviews could not be loaded.", "REVIEWS_PROVIDER_ERROR");
  }
  const reviews = (parsed.reviews ?? []).flatMap((entry) => {
    const review = reviewSchema.safeParse(entry);
    return review.success ? [review.data] : [];
  });
  return { reviews, listing: parsed.googleMapsUri, attributions: parsed.attributions ?? [] };
}
