import { z } from "zod";

export const cmsKind = z.enum(["Page", "Post", "Template", "Slide"]);
export type CmsKind = z.infer<typeof cmsKind>;
export const cmsSlug = z.string().trim().min(1).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const contentUrl = z.string().trim().min(1).max(1000).refine((value) => {
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return false;
  if (value.startsWith("/")) return !value.startsWith("//");
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}, "Use an internal path or an HTTPS URL.");

const button = z.strictObject({ label: z.string().trim().min(1).max(80), url: contentUrl });
const blocks = z.array(z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("Heading"), text: z.string().trim().min(1).max(160) }),
  z.strictObject({ type: z.literal("Text"), text: z.string().trim().min(1).max(8000) }),
  z.strictObject({ type: z.literal("Image"), mediaId: z.uuid(), altText: z.string().trim().max(300).default("") }),
  z.strictObject({ type: z.literal("ImagePlaceholder"), label: z.string().trim().min(1).max(160) }),
  z.strictObject({ type: z.literal("Button"), ...button.shape })
])).max(32);

export const structuredContent = z.strictObject({
  title: z.string().trim().min(1).max(160),
  slug: cmsSlug,
  layout: z.enum(["Standard", "Feature"]).default("Standard"),
  seoTitle: z.string().trim().max(160).default(""),
  seoDescription: z.string().trim().max(320).default(""),
  showInNav: z.boolean().default(false),
  featuredImageId: z.uuid().optional(),
  blocks
});

export const transitionEffect = z.enum(["none", "fade", "slide_left", "slide_right", "zoom"]);
const displayDuration = z.number().int().min(2000).max(60000);
const hexColor = z.string().regex(/^#[a-fA-F0-9]{6}$/);
export const slideContent = z.strictObject({
  title: z.string().trim().min(1).max(160),
  slug: cmsSlug,
  mediaType: z.enum(["Image", "Video"]).default("Image"),
  mediaAssetId: z.uuid().optional(),
  imageId: z.uuid().optional(),
  mobileImageId: z.uuid().optional(),
  posterAssetId: z.uuid().optional(),
  captionsAssetId: z.uuid().optional(),
  altText: z.string().trim().max(300),
  headline: z.string().trim().min(1).max(160),
  headlineColor: hexColor.optional(),
  headlineSize: z.number().int().min(32).max(96).optional(),
  subheading: z.string().trim().max(400).default(""),
  subheadingColor: hexColor.optional(),
  subheadingSize: z.number().int().min(16).max(40).optional(),
  cta: button.optional(),
  sortOrder: z.number().int().min(0).max(9999).default(0),
  isActive: z.boolean().default(true),
  overlayColor: hexColor.optional(),
  overlayOpacity: z.number().int().min(0).max(90).optional(),
  textAlignment: z.enum(["Left", "Center", "Right"]).optional(),
  focalPoint: z.object({ x: z.number().int().min(0).max(100), y: z.number().int().min(0).max(100) }).default({ x: 50, y: 50 }),
  durationMs: displayDuration.optional(),
  transitionEffect: transitionEffect.optional(),
  videoAdvance: z.enum(["Ended", "Timeout"]).default("Ended")
}).superRefine((slide, issues) => {
  if (!(slide.mediaAssetId ?? slide.imageId) || (slide.mediaType === "Video" && !slide.posterAssetId)) {
    issues.addIssue({ code: "custom", path: ["mediaAssetId"], message: "Select slide media and a still poster for video slides." });
  }
  if (slide.mediaType === "Image" && (slide.posterAssetId || slide.captionsAssetId)) {
    issues.addIssue({ code: "custom", path: ["mediaType"], message: "Posters and captions are used with video slides." });
  }
  if (slide.mediaType === "Video" && slide.videoAdvance === "Timeout" && !slide.durationMs) {
    issues.addIssue({ code: "custom", path: ["durationMs"], message: "Set a display duration for a timed video." });
  }
});

export const heroSettingsInput = z.strictObject({
  autoplay: z.boolean(),
  transition: z.union([transitionEffect, z.enum(["Fade", "Slide"])]).transform(normalizeTransition),
  intervalMs: displayDuration,
  transitionMs: z.number().int().min(0).max(2000).default(600),
  loop: z.boolean().default(true),
  showArrows: z.boolean().default(true),
  showIndicators: z.boolean().default(true),
  pauseOnInteraction: z.boolean().default(true),
  textPosition: z.enum(["Left", "Center", "Right"]),
  overlay: z.number().int().min(62).max(90)
});

export function normalizeTransition(value: string) {
  if (value === "Slide") return "slide_left";
  const effect = transitionEffect.safeParse(value);
  return effect.success ? effect.data : "fade";
}

export const defaultHeroSettings = {
  autoplay: true, transition: "fade", intervalMs: 6000, textPosition: "Left", overlay: 72,
  transitionMs: 600, loop: true, showArrows: true, showIndicators: true, pauseOnInteraction: true
} as const;

export type StructuredContent = z.infer<typeof structuredContent>;
export type SlideContent = z.infer<typeof slideContent>;
export type CmsContent = StructuredContent | SlideContent;

export function readContent(kind: CmsKind, value: unknown): CmsContent {
  return kind === "Slide" ? slideContent.parse(value) : structuredContent.parse(value);
}

export function contentMedia(content: CmsContent) {
  const image = (id?: string) => ({ id, kind: "image" });
  if ("blocks" in content) {
    return [image(content.featuredImageId), ...content.blocks.flatMap((block) => block.type === "Image" ? [image(block.mediaId)] : [])];
  }
  return [
    { id: content.mediaAssetId ?? content.imageId, kind: content.mediaType.toLowerCase() },
    image(content.mobileImageId), image(content.posterAssetId), { id: content.captionsAssetId, kind: "text" }
  ];
}

export function cmsPath(kind: "Page" | "Post", slug: string) {
  return (kind === "Page" ? "/pages/" : "/posts/") + slug;
}
