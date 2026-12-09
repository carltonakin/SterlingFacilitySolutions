import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { contentUrl, slideContent } from "../src/domain/cms-content.js";
import { adminBookingMessage, adminBookingNotices } from "../src/services/booking-notice.js";

describe("website content and booking alerts", () => {
  it("presents username and password as the primary portal sign-in", () => {
    const html = readFileSync("public/portal.html", "utf8");
    const script = readFileSync("public/portal.js", "utf8");
    expect(html).toContain('name="username"');
    expect(html).toContain('name="password"');
    expect(html).toContain('autocomplete="username"');
    expect(html).not.toContain("Email my secure link");
    expect(html).toContain('method="post"');
    expect(script).toContain('request("/api/auth/password"');
    expect(script).not.toContain('request("/api/auth/magic-link"');
  });

  it("accepts internal and HTTPS destinations and rejects unsafe or credential-bearing links", () => {
    expect(contentUrl.parse("/book?service=office")).toBe("/book?service=office");
    expect(contentUrl.safeParse("https://example.invalid/services").success).toBe(true);
    for (const invalid of ["javascript:alert(1)", "//example.invalid", "/\\example.invalid", "https://admin:pass@example.invalid"]) {
      expect(contentUrl.safeParse(invalid).success).toBe(false);
    }
  });

  it("accepts optional banner typography and validates the color and size of each text element", () => {
    const existing = {
      title: "Residential cleaning", slug: "residential-cleaning", headline: "Come home to a fresh start",
      altText: "", imageId: "10000000-0000-4000-8000-000000000099"
    };
    expect(slideContent.parse(existing).headlineColor).toBeUndefined();
    const typography = { headlineColor: "#FFcc66", headlineSize: 72, subheadingColor: "#ffffff", subheadingSize: 24 };
    expect(slideContent.parse({ ...existing, ...typography })).toMatchObject(typography);
    for (const invalid of [
      { headlineColor: "red" }, { subheadingColor: "#fff" },
      { headlineSize: 97 }, { headlineSize: 48.5 }, { subheadingSize: 15 }, { subheadingSize: "20" }
    ]) {
      expect(slideContent.safeParse({ ...existing, ...invalid }).success).toBe(false);
    }
  });

  it("uses typography from the CMS form in both draft previews and lets editors reset each value", async () => {
    const form = new FormData();
    const fields = {
      headline: "Come home to a fresh start", subheading: "Book a detailed clean",
      headlineColor: "#ffcc66", headlineSize: "72", subheadingColor: "#ffffff", subheadingSize: "24"
    };
    for (const [name, value] of Object.entries(fields)) form.set(name, value);
    const devices = { innerHTML: "" };
    const root = { innerHTML: "", querySelectorAll: () => [] };
    const globals = {
      form, root, FormData: function () { return form; },
      escapeHtml: (value: string | undefined) => value ?? "",
      $: () => devices,
      request: async () => ({ data: { overlay: 72, textPosition: "Left" } })
    };
    const scripts = ["public/banner-typography.js", "public/portal-cms.js"].map((file) => readFileSync(file, "utf8")).join("\n");
    const context = scripts + "\npreviewCmsDraft('Slide', readCmsForm('Slide', form), root);";
    await runInNewContext(context, { ...globals });
    expect(devices.innerHTML.match(/--banner-headline-color:#ffcc66;--banner-headline-size:72;--banner-subheading-color:#ffffff;--banner-subheading-size:24/g)).toHaveLength(2);

    form.set("headlineColorDefault", "on");
    form.set("subheadingSize", "");
    await runInNewContext(context, { ...globals });
    expect(devices.innerHTML.match(/--banner-headline-size:72;--banner-subheading-color:#ffffff/g)).toHaveLength(2);
    expect(devices.innerHTML).not.toContain("--banner-headline-color");
    expect(devices.innerHTML).not.toContain("--banner-subheading-size");
  });

  it("deduplicates recipients and uses the business timezone and a protected booking link in alerts", () => {
    const phone = "+12025550122";
    const row = {
      id: "10000000-0000-4000-8000-000000000099", reference: "SFS-B-SYNTHETIC",
      status: "Pending Confirmation", scheduledStart: new Date("2026-07-03T13:00:00Z")
    };
    const [event, duplicate] = adminBookingNotices(row, "Office cleaning", [phone, phone]);
    expect(duplicate).toBeUndefined();
    expect(event!.recipient).toBe(phone);
    const message = adminBookingMessage(JSON.parse(event!.payload), "https://example.invalid", "America/New_York");
    expect(message).toContain("9:00 AM EDT");
    expect(message).toContain("Office cleaning");
    expect(message).toContain("https://example.invalid/portal.html?booking=" + row.id);
  });

  it("rotates images and videos, recovers blocked playback, and honors manual navigation and motion preferences", async () => {
    type Slide = { mediaType?: string; imageId?: string; mediaAssetId?: string; posterAssetId?: string; mobileImageId?: string; headline: string; durationMs?: number; videoAdvance?: string;
      headlineColor?: string; headlineSize?: number; subheadingColor?: string; subheadingSize?: number };
    function preview(reducedMotion: boolean, slides: Slide[] = [
      { imageId: "first", mobileImageId: "first-mobile", headline: "Residential",
        headlineColor: "#ffcc66", headlineSize: 72, subheadingColor: "#ffffff", subheadingSize: 24 },
      { imageId: "second", headline: "Commercial" }
    ], autoplayBlocked = false) {
      let scheduled: (() => void) | undefined;
      let duration: number | undefined;
      let busy = false;
      const listeners = new Map<string, () => void>();
      const videoListeners = new Map<string, () => void>();
      const video = {
        paused: true, hidden: true, muted: false, duration: 2, src: "",
        pause() { this.paused = true; },
        load() {},
        getAttribute() { return this.src; },
        removeAttribute() { this.src = ""; },
        querySelector() { return null; },
        async play() { if (autoplayBlocked) throw Error("Autoplay blocked"); this.paused = false; },
        addEventListener(name: string, callback: () => void) { videoListeners.set(name, callback); }
      };
      const stage = { innerHTML: "", querySelector: (selector: string) => selector === "video" ? video : undefined };
      const status = { textContent: "" };
      const control = (dataset: Record<string, string>) => ({
        dataset, textContent: "", attributes: new Map<string, string>(),
        setAttribute(name: string, value: string) { this.attributes.set(name, value); },
        addEventListener(name: string, callback: () => void) { listeners.set(name + JSON.stringify(dataset), callback); },
        hasAttribute: (name: string) => name === "data-step" && "step" in dataset
      });
      const play = control({ play: "" });
      const next = control({ step: "1" });
      const indicators = [control({ slide: "0" }), control({ slide: "1" })];
      const elements: Record<string, unknown> = { ".banner-stage": stage, "[data-play]": play, "[data-banner-status]": status };
      const root = {
        style: { setProperty() {} }, dataset: {}, hidden: true,
        setAttribute() {},
        matches: () => busy,
        querySelector: (selector: string) => elements[selector],
        querySelectorAll: (selector: string) => selector === "[data-slide]" ? indicators : [next, ...indicators],
        addEventListener: (name: string, callback: () => void) => listeners.set(name, callback)
      };
      const fallback = { hidden: false };
      const globals = {
        AbortController,
        root, settings: { intervalMs: 6000, transition: "Fade", autoplay: true, overlay: 72, textPosition: "Left" },
        slides,
        escapeHtml: (value: string | undefined) => value ?? "",
        matchMedia: () => ({ matches: reducedMotion, addEventListener() {} }),
        document: { hidden: false, addEventListener() {}, getElementById: () => fallback },
        setTimeout: (callback: () => void, ms: number) => { scheduled = callback; duration = ms; },
        clearTimeout: () => { scheduled = undefined; duration = undefined; }
      };
      const scripts = ["public/banner-typography.js", "public/website.js"].map((file) => readFileSync(file, "utf8")).join("\n");
      runInNewContext(scripts + "\nshowHomeBanners(root, slides, settings);", globals);
      return { stage, status, play, fallback, indicators, video, scheduled: () => scheduled, duration: () => duration,
        setBusy(value: boolean) { busy = value; listeners.get(value ? "pointerenter" : "pointerleave")?.(); },
        next: () => listeners.get('click{"step":"1"}')?.(),
        fire: (event: string) => videoListeners.get(event)?.()
      };
    }
    const normal = preview(false);
    expect(normal.fallback.hidden).toBe(true);
    expect(normal.stage.innerHTML).toContain("/api/public/cms/media/first-mobile");
    expect(normal.stage.innerHTML).toContain('fetchpriority="high"');
    expect(normal.stage.innerHTML).toContain("--banner-headline-color:#ffcc66;--banner-headline-size:72;--banner-subheading-color:#ffffff;--banner-subheading-size:24");
    expect(normal.stage.innerHTML).not.toContain("/api/public/cms/media/second");
    normal.scheduled()?.();
    expect(normal.stage.innerHTML).toContain("Commercial");
    expect(normal.stage.innerHTML).not.toContain("--banner-headline-color");
    expect(normal.indicators[1]?.attributes.get("aria-current")).toBe("true");
    normal.setBusy(true);
    expect(normal.scheduled()).toBeUndefined();
    normal.next();
    expect(normal.status.textContent).toContain("Residential");
    normal.setBusy(false);
    expect(normal.scheduled()).toBeTypeOf("function");
    const reduced = preview(true);
    expect(reduced.play.textContent).toBe("Play");
    expect(reduced.scheduled()).toBeUndefined();
    const mixed = [
      { mediaType: "Video", mediaAssetId: "clip", posterAssetId: "poster", headline: "Video", videoAdvance: "Ended" },
      { mediaType: "Image", mediaAssetId: "office", headline: "Office", durationMs: 9000 }
    ];
    const ready = preview(false, mixed);
    expect(ready.stage.innerHTML).toContain("/api/public/cms/media/poster");
    expect(ready.video.src).toBe("/api/public/cms/media/clip");
    expect(ready.video.muted).toBe(true);
    ready.fire("playing");
    expect(ready.video.hidden).toBe(false);
    ready.fire("ended");
    expect(ready.stage.innerHTML).toContain("Office");
    expect(ready.duration()).toBeGreaterThan(8900);
    expect(ready.video.src).toBe("");
    const blocked = preview(false, mixed, true);
    await Promise.resolve();
    await Promise.resolve();
    expect(blocked.video.hidden).toBe(true);
    blocked.scheduled()?.();
    expect(blocked.stage.innerHTML).toContain("Office");
    const timed = preview(false, [{ ...mixed[0]!, videoAdvance: "Timeout", durationMs: 3000 }, mixed[1]!]);
    timed.fire("ended");
    expect(timed.stage.innerHTML).toContain("Video");
    expect(timed.duration()).toBe(3000);
    timed.scheduled()?.();
    expect(timed.stage.innerHTML).toContain("Office");
    const quiet = preview(true, mixed);
    expect(quiet.video.src).toBe("");
    expect(quiet.scheduled()).toBeUndefined();
  });
});
