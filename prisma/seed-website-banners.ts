import { readFile } from "node:fs/promises";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { slideContent } from "../src/domain/cms-content.js";
import { inspectVideo } from "../src/domain/website-media.js";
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
  },
  {
    // Clip and poster frames by Gustavo Fring: https://www.pexels.com/video/6496244/
    slug: "living-room-cleaning", file: "vacuuming", title: "Living room cleaning",
    headline: "A cleaner home, room by room",
    subheading: "Book a residential clean for the rooms you use every day.",
    altText: "A Black woman vacuuming a bright living room", focalPoint: { x: 65, y: 12 },
    video: true
  },
  {
    // Clip and poster frames by Tima Miroshnichenko: https://www.pexels.com/video/a-woman-cleaning-a-glass-6196271/
    slug: "interior-glass-cleaning", file: "glass-care", title: "Interior glass cleaning",
    headline: "A clear finish for your space",
    subheading: "Add interior glass cleaning to your next service.",
    altText: "A Black woman wiping a glass door with a microfiber cloth", focalPoint: { x: 34, y: 18 },
    textAlignment: "Right", video: true
  }
] as const;

export async function seedWebsiteBanners(prisma: PrismaClient, actor: string) {
  if (await prisma.cmsEntry.count({ where: { kind: "Slide" } })) return;
  const slides = await Promise.all(starterSlides.map(async (slide, index) => {
    const isVideo = "video" in slide;
    const assetPrefix = `61010000-0000-4000-8000-0000000000${index + 1}`;
    const desktop = assetPrefix + "1";
    const mobile = assetPrefix + "2";
    const clip = assetPrefix + "3";
    const files = [
      { id: desktop, file: slide.file + ".webp", name: isVideo ? "poster" : "photo" },
      { id: mobile, file: slide.file + "-mobile.webp", name: "mobile photo" },
      ...(isVideo ? [{ id: clip, file: slide.file + ".mp4", name: "video" }] : [])
    ];
    const media = await Promise.all(files.map(async ({ id, file, name }) => {
      const bytes = await readFile(path.resolve("assets", "homepage-banners", file));
      const mimeType = file.endsWith(".mp4") ? "video/mp4" : "image/webp";
      const metadata = mimeType === "video/mp4" ? inspectVideo(bytes, mimeType) : await sharp(bytes).metadata();
      return {
        id, title: `${slide.title} (${name})`, altText: slide.altText, mimeType,
        objectPath: "bundled/homepage/" + file, imageBytes: bytes.length,
        width: metadata.width, height: metadata.height, editedBy: actor,
        durationMs: "durationMs" in metadata ? metadata.durationMs : null,
        hasAudio: "hasAudio" in metadata && metadata.hasAudio
      };
    }));
    const draft = slideContent.parse({
      slug: slide.slug, title: slide.title, headline: slide.headline, subheading: slide.subheading,
      altText: slide.altText, focalPoint: slide.focalPoint, sortOrder: index,
      mediaType: isVideo ? "Video" : "Image", mediaAssetId: isVideo ? clip : desktop,
      mobileImageId: mobile, posterAssetId: isVideo ? desktop : undefined,
      textAlignment: "textAlignment" in slide ? slide.textAlignment : undefined,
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
