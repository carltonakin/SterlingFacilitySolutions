import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { env } from "../config/env.js";
import { cmsKind, cmsPath, contentMedia, defaultHeroSettings, normalizeTransition, readContent, structuredContent,
  type CmsContent, type CmsKind, type StructuredContent } from "../domain/cms-content.js";
import { HttpError } from "../lib/http-error.js";
import { prisma } from "../lib/prisma.js";

export async function lockCms(tx: Prisma.TransactionClient) {
  const [lock] = await tx.$queryRaw<Array<{ result: number }>>`
    DECLARE @result int;
    EXEC @result = sp_getapplock @Resource = 'Sterling:WebsiteCMS',
      @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 7000;
    SELECT @result AS result;
  `;
  if (!lock || lock.result < 0) throw new HttpError(409, "Website content is being updated. Retry shortly.", "CMS_BUSY");
}

export async function checkMedia(tx: Prisma.TransactionClient, content: CmsContent, publish = false) {
  const use = contentMedia(content).filter((row): row is { id: string; kind: string } => Boolean(row.id));
  const ids = [...new Set(use.map(({ id }) => id))];
  const media = ids.length ? await tx.cmsMedia.findMany({
    where: { id: { in: ids }, isArchived: false, objectPath: { not: null } },
    select: { id: true, mimeType: true, hasAudio: true }
  }) : [];
  const byId = new Map(media.map((row) => [row.id, row]));
  if (use.some(({ id, kind }) => !byId.get(id)?.mimeType?.startsWith(kind + "/"))) {
    throw new HttpError(422, "Select an active, uploaded asset that matches each field.", "MEDIA_UNAVAILABLE");
  }
  if (publish && !("blocks" in content) && content.mediaType === "Video" && !content.captionsAssetId &&
      byId.get(content.mediaAssetId ?? content.imageId ?? "")?.hasAudio) {
    throw new HttpError(422, "Add WebVTT captions for clips with an audio track.", "CAPTIONS_REQUIRED");
  }
  return ids;
}

export async function syncReferences(tx: Prisma.TransactionClient, entryId: string, stage: "Draft" | "Published", ids: string[]) {
  await tx.cmsMediaReference.deleteMany({ where: { entryId, stage } });
  if (ids.length) await tx.cmsMediaReference.createMany({ data: ids.map((mediaId) => ({ entryId, mediaId, stage })) });
}

export async function history(tx: Prisma.TransactionClient, entry: { id: string; version: number; editedBy: string; draft: string }, action: string) {
  await tx.cmsRevision.create({ data: { entryId: entry.id, version: entry.version, editedBy: entry.editedBy, action, snapshot: entry.draft } });
}

export async function saveDraft(tx: Prisma.TransactionClient, kind: CmsKind, content: CmsContent, actor: string, current?: { id: string; version: number }) {
  const existing = await tx.cmsEntry.findUnique({ where: { kind_slug: { kind, slug: content.slug } }, select: { id: true } });
  if (existing && existing.id !== current?.id) throw new HttpError(409, "That slug already belongs to an entry.", "SLUG_IN_USE");
  const ids = await checkMedia(tx, content);
  const fields = { slug: content.slug, title: content.title, draft: JSON.stringify(content), editedBy: actor };
  const record = current
    ? await tx.cmsEntry.update({ where: { id: current.id }, data: { ...fields, version: { increment: 1 } } })
    : await tx.cmsEntry.create({ data: { ...fields, kind } });
  await syncReferences(tx, record.id, "Draft", ids);
  await history(tx, record, "Saved");
  return record;
}

export async function homepageContent() {
  const [entries, settings] = await Promise.all([
    prisma.cmsEntry.findMany({
      where: { kind: { in: ["Page", "Post", "Slide"] }, publishedAt: { not: null }, archivedAt: null },
      select: { id: true, kind: true, published: true }, orderBy: { publishedAt: "desc" }
    }),
    prisma.heroSettings.findUnique({ where: { id: 1 } })
  ]);
  const slides = [];
  const navigation = [];
  for (const entry of entries) {
    if (!entry.published) continue;
    const content = readContent(cmsKind.parse(entry.kind), JSON.parse(entry.published));
    if (!("blocks" in content)) {
      if (content.isActive) slides.push({ ...content, id: entry.id });
    } else if (content.showInNav && (entry.kind === "Page" || entry.kind === "Post")) {
      navigation.push({ title: content.title, url: cmsPath(entry.kind, content.slug) });
    }
  }
  return {
    slides: slides.sort((a, b) => a.sortOrder - b.sortOrder || a.slug.localeCompare(b.slug)),
    settings: settings ? { ...settings, transition: normalizeTransition(settings.transition) } : defaultHeroSettings, navigation
  };
}

export async function publicEntry(kind: "Page" | "Post", slug: string) {
  const entry = await prisma.cmsRoute.findUnique({ where: { path: cmsPath(kind, slug) }, include: { entry: true } });
  if (!entry?.entry.published || !entry.entry.publishedAt || entry.entry.archivedAt) return;
  return structuredContent.parse(JSON.parse(entry.entry.published));
}

export async function editorialSitemap(origin: string) {
  const rows = await prisma.cmsEntry.findMany({
    where: { kind: { in: ["Page", "Post"] }, publishedSlug: { not: null }, publishedAt: { not: null }, archivedAt: null },
    select: { kind: true, publishedSlug: true, publishedAt: true }, orderBy: { publishedAt: "desc" }, take: 40_000
  });
  return rows.map((row) => {
    const path = cmsPath(row.kind === "Page" ? "Page" : "Post", row.publishedSlug!);
    return `  <url><loc>${new URL(path, origin).href}</loc><lastmod>${row.publishedAt!.toISOString().slice(0, 10)}</lastmod></url>\n`;
  }).join("");
}

export const publicMediaUrl = (id: string) => "/api/public/cms/media/" + encodeURIComponent(id);
const safeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);

export function renderContent(content: StructuredContent) {
  const featured = content.featuredImageId
    ? `<img class="content-featured" src="${publicMediaUrl(content.featuredImageId)}" alt="" fetchpriority="high">` : "";
  return `${featured}<div class="cms-blocks">${content.blocks.map((block) => {
    switch (block.type) {
      case "Heading": return `<h2>${safeHtml(block.text)}</h2>`;
      case "Text": return `<p>${safeHtml(block.text)}</p>`;
      case "Image": return `<img src="${publicMediaUrl(block.mediaId)}" alt="${safeHtml(block.altText)}" loading="lazy">`;
      case "Button": return `<p><a class="button" href="${safeHtml(block.url)}">${safeHtml(block.label)}</a></p>`;
      case "ImagePlaceholder": return "";
    }
  }).join("")}</div>`;
}

export function publicEntryHtml(kind: "Page" | "Post", content: StructuredContent) {
  const canonical = new URL(cmsPath(kind, content.slug), env.APP_BASE_URL).href;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${safeHtml(content.seoTitle || content.title)} | Sterling Facility Solutions</title><meta name="description" content="${safeHtml(content.seoDescription)}">
  <link rel="canonical" href="${safeHtml(canonical)}"><link rel="icon" type="image/jpeg" href="/sterling-logo.jpg">
  <link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/brand.css"><link rel="stylesheet" href="/website.css">
  <script src="/app.js" defer></script><script src="/website.js" defer></script></head>
  <body><a class="skip-link" href="#main">Skip to content</a>
  <header class="site-header"><div class="container nav-shell"><a class="brand" href="/"><span class="brand-emblem"><img src="/sterling-logo.jpg" alt="" width="768" height="768"></span><span><strong>Sterling</strong><small>Facility Solutions</small></span></a>
  <button class="nav-toggle" type="button" aria-expanded="false" aria-controls="primary-nav"><span class="sr-only">Open menu</span><i></i><i></i><i></i></button>
  <nav id="primary-nav" class="primary-nav" aria-label="Primary navigation"><a href="/#services">Services</a><span data-cms-nav class="cms-nav" hidden></span><a href="/portal.html">Client login</a><a class="button button-small" href="/book">Book Online</a></nav></div></header>
  <main id="main" class="section"><article class="container content-page ${content.layout === "Feature" ? "content-page-feature" : ""}"><h1>${safeHtml(content.title)}</h1>${renderContent(content)}</article></main>
  <footer class="site-footer"><div class="container footer-bottom"><span>Sterling Facility Solutions</span><a href="/">Home</a></div></footer></body></html>`;
}

export const entryListInput = z.object({
  kind: cmsKind,
  page: z.coerce.number().int().min(1).max(1000).default(1),
  q: z.string().trim().max(120).optional()
});

