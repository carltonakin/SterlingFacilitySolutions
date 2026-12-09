import { readFile } from "node:fs/promises";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { slideContent } from "../src/domain/cms-content.js";
import { checkMedia, history, lockCms, syncReferences } from "../src/services/cms-service.js";

const starterSlides = [
  {
    slug: "commercial-office-care", file: "office", title: "Commercial and office cleaning",
    headline: "A cleaner space for every workday",
    subheading: "Commercial and office cleaning from Sterling Facility Solutions.",
    altText: "Two Black cleaners wiping a conference table and a glass partition", focalPoint: { x: 60, y: 24 }
  },
  {
    slug: "residential-deep-cleaning", file: "residential", title: "Residential deep cleaning",
    headline: "Come home to a fresh start",
    subheading: "Book a detailed clean for your home, move-in, or move-out.",
    altText: "A Black woman wiping a kitchen countertop", focalPoint: { x: 50, y: 20 }
  },
  {
    slug: "detail-cleaning", file: "surface-cleaning", title: "Detail cleaning",
    headline: "Care for the details you touch every day",
    subheading: "Schedule cleaning for your workplace or home.",
    altText: "A Black woman wiping a glass shower partition with a microfiber cloth", focalPoint: { x: 55, y: 32 }
  }
] as const;

export async function seedWebsiteBanners(prisma: PrismaClient, actor: string) {
  if (await prisma.cmsEntry.count({ where: { kind: "Slide" } })) return;
  const slides = await Promise.all(starterSlides.map(async (slide, index) => {
    const assetPrefix = `61010000-0000-4000-8000-0000000000${index + 1}`;
    const desktop = assetPrefix + "1";
    const mobile = assetPrefix + "2";
    const files = [
      { id: desktop, file: slide.file + ".webp", name: "photo" },
      { id: mobile, file: slide.file + "-mobile.webp", name: "mobile photo" }
    ];
    const media = await Promise.all(files.map(async ({ id, file, name }) => {
      const bytes = await readFile(path.resolve("assets", "homepage-banners", file));
      const { width, height } = await sharp(bytes).metadata();
      return {
        id, title: `${slide.title} (${name})`, altText: slide.altText, mimeType: "image/webp",
        objectPath: "bundled/homepage/" + file, imageBytes: bytes.length,
        width, height, editedBy: actor
      };
    }));
    const draft = slideContent.parse({
      slug: slide.slug, title: slide.title, headline: slide.headline, subheading: slide.subheading,
      altText: slide.altText, focalPoint: slide.focalPoint, sortOrder: index,
      mediaType: "Image", mediaAssetId: desktop, mobileImageId: mobile,
      headlineColor: "#ffffff", subheadingColor: "#ffffff", overlayOpacity: 58,
      cta: { label: "Book Online", url: "/book" }
    });
    return { draft, media };
  }));
  await prisma.$transaction(async (tx) => {
    await lockCms(tx);
    if (await tx.cmsEntry.count({ where: { kind: "Slide" } })) return;
    for (const { draft, media } of slides) {
      for (const asset of media) await tx.cmsMedia.upsert({ where: { id: asset.id }, update: {}, create: asset });
      const mediaIds = await checkMedia(tx, draft, true);
      const snapshot = JSON.stringify(draft);
      const entry = await tx.cmsEntry.create({ data: {
        kind: "Slide", slug: draft.slug, title: draft.title, editedBy: actor, draft: snapshot,
        published: snapshot, publishedSlug: draft.slug, publishedAt: new Date()
      } });
      await syncReferences(tx, entry.id, "Draft", mediaIds);
      await syncReferences(tx, entry.id, "Published", mediaIds);
      await history(tx, entry, "Publish");
    }
  }, { maxWait: 15_000, timeout: 25_000 });
}
