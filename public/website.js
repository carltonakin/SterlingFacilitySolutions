function showSiteNavigation(navigation) {
  const menu = document.querySelector("[data-cms-nav]");
  if (!menu || !navigation.length) return;
  const disclosure = document.createElement("details");
  const trigger = document.createElement("summary");
  trigger.textContent = "More";
  const links = document.createElement("div");
  links.className = "cms-nav-links";
  links.append(...navigation.map(({ title, url }) => {
    const link = document.createElement("a");
    link.href = url;
    link.textContent = title;
    return link;
  }));
  disclosure.append(trigger, links);
  menu.replaceChildren(disclosure);
  menu.hidden = false;
}

function showHomeBanners(root, slides, settings) {
  if (!slides.length) return;
  const base = "/api/public/cms/media/";
  const media = (id) => escapeHtml(base + encodeURIComponent(id));
  const multiple = slides.length > 1;
  const hasVideo = slides.some(({ mediaType }) => mediaType === "Video");
  const indicators = slides.map((_, index) =>
    `<button type="button" data-slide="${index}" aria-label="Show slide ${index + 1}"></button>`).join("");
  root.innerHTML = `<div class="banner-stage"></div>${multiple || hasVideo ? `<div class="banner-controls container">
    ${multiple && settings.showArrows !== false ? '<button type="button" data-step="-1">Previous</button><button type="button" data-step="1">Next</button>' : ""}
    ${multiple && settings.showIndicators !== false ? `<div class="banner-indicators">${indicators}</div>` : ""}
    <button type="button" data-play>Pause</button><span class="sr-only" data-banner-status aria-live="polite"></span>
  </div>` : ""}`;
  if (multiple) {
    root.tabIndex = 0;
    root.setAttribute("aria-roledescription", "carousel");
    root.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight");
  }
  const stage = root.querySelector(".banner-stage");
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const listeners = new AbortController();
  const play = root.querySelector("[data-play]");
  let slideListeners;
  let active = 0;
  let playing = Boolean(settings.autoplay) && !motion.matches;
  let video;
  let captions;
  let videoFailed;
  let videoStarted;
  let playPending = false;
  let manualPlay = false;
  let deadline;
  let remaining;
  let timer;
  const canMove = () => multiple && (settings.loop !== false || active < slides.length - 1);
  const canPlay = () => playing && !document.hidden &&
    (manualPlay || settings.pauseOnInteraction === false || !root.matches(":hover, :focus-within"));
  const imageDuration = () => slides[active].durationMs ?? settings.intervalMs ?? 6000;
  const endedVideo = () => slides[active].mediaType === "Video" && slides[active].videoAdvance !== "Timeout";

  function stopTimer() {
    if (deadline !== undefined) remaining = Math.max(0, deadline - Date.now());
    deadline = undefined;
    clearTimeout(timer);
  }

  function synchronize() {
    stopTimer();
    if (play) play.textContent = playing ? "Pause" : "Play";
    if (!canPlay()) { video?.pause(); return; }
    if (canMove()) {
      deadline = Date.now() + remaining;
      timer = setTimeout(() => {
        deadline = undefined;
        if (!canPlay()) { remaining = 0; return; }
        render(active + 1, false);
      }, remaining);
    }
    if (video && !videoFailed && !motion.matches && video.paused && !video.ended && !playPending) {
      const candidate = video;
      playPending = true;
      candidate.muted = true;
      if (!candidate.getAttribute("src")) candidate.src = base + encodeURIComponent(slides[active].mediaAssetId);
      candidate.play().catch(() => {
        if (candidate === video && canPlay()) failVideo();
      }).finally(() => { if (candidate === video) playPending = false; });
    }
  }

  function failVideo() {
    if (videoFailed || !video) return;
    videoFailed = true;
    video.hidden = true;
    if (captions) captions.hidden = true;
    video.pause();
    stopTimer();
    remaining = Math.min(remaining || imageDuration(), imageDuration());
    synchronize();
  }

  function render(index, announce) {
    stopTimer();
    slideListeners?.abort();
    if (video) {
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
    video = undefined;
    captions = undefined;
    videoFailed = false;
    videoStarted = false;
    playPending = false;
    active = settings.loop === false
      ? Math.min(slides.length - 1, Math.max(0, index)) : (index + slides.length) % slides.length;
    const slide = slides[active];
    const isVideo = slide.mediaType === "Video";
    const poster = isVideo ? slide.posterAssetId : slide.mediaAssetId ?? slide.imageId;
    const mobile = slide.mobileImageId ? `<source media="(max-width: 640px)" srcset="${media(slide.mobileImageId)}">` : "";
    root.dataset.position = slide.textAlignment ?? settings.textPosition;
    root.dataset.transition = slide.transitionEffect ?? settings.transition;
    root.style.setProperty("--banner-transition-ms", `${settings.transitionMs ?? 600}ms`);
    root.style.setProperty("--banner-overlay", String((slide.overlayOpacity ?? settings.overlay) / 100));
    root.style.setProperty("--banner-overlay-color", slide.overlayColor ?? "#04101d");
    root.style.setProperty("--banner-focal", `${slide.focalPoint?.x ?? 50}% ${slide.focalPoint?.y ?? 50}%`);
    stage.innerHTML = `<div class="banner-panel"><picture>${mobile}<img src="${media(poster)}" alt="${escapeHtml(slide.altText)}" ${active === 0 ? 'fetchpriority="high"' : 'decoding="async"'}></picture>
      ${isVideo ? `<video playsinline muted preload="none" hidden aria-label="${escapeHtml(slide.altText || slide.headline)}">${slide.captionsAssetId ? `<track kind="captions" srclang="en" label="English" src="${media(slide.captionsAssetId)}">` : ""}</video>` : ""}
      <div class="container banner-copy"><div class="banner-copy-inner" style="${bannerTypographyStyle(slide)}"><h1 class="banner-headline">${escapeHtml(slide.headline)}</h1>
      ${slide.subheading ? `<p>${escapeHtml(slide.subheading)}</p>` : ""}
      <a class="button" href="${escapeHtml(slide.cta?.url ?? "/book")}">${escapeHtml(slide.cta?.label ?? "Book Online")}</a></div></div>
      ${isVideo && slide.captionsAssetId ? '<div class="banner-captions" aria-live="off" hidden></div>' : ""}</div>`;
    remaining = endedVideo() && !motion.matches ? 8000 : imageDuration();
    if (isVideo) {
      video = stage.querySelector("video");
      slideListeners = new AbortController();
      const options = { signal: slideListeners.signal };
      captions = stage.querySelector(".banner-captions");
      const track = video.querySelector("track");
      function updateCaptions() {
        if (!track || !captions) return;
        captions.textContent = [...(track.track.activeCues ?? [])].map((cue) => cue.text).join("\n");
        captions.hidden = video.hidden || !captions.textContent;
      }
      if (track && captions) {
        track.track.mode = "hidden";
        track.track.addEventListener("cuechange", updateCaptions, options);
      }
      video.addEventListener("playing", () => {
        if (!canPlay() || motion.matches) { video.pause(); return; }
        video.hidden = false;
        updateCaptions();
        if (endedVideo() && !videoStarted) {
          videoStarted = true;
          stopTimer();
          remaining = Math.min(65000, (Number.isFinite(video.duration) ? video.duration * 1000 : 60000) + 3000);
          synchronize();
        }
      }, options);
      video.addEventListener("error", failVideo, options);
      video.addEventListener("ended", () => {
        if (!endedVideo() || !canMove()) return;
        if (canPlay()) render(active + 1, false);
        else { stopTimer(); remaining = 0; }
      }, options);
    }
    root.querySelectorAll("[data-slide]").forEach((element, position) => {
      element.setAttribute("aria-current", String(position === active));
    });
    if (settings.loop === false) {
      const previous = root.querySelector('[data-step="-1"]');
      const next = root.querySelector('[data-step="1"]');
      if (previous) previous.disabled = active === 0;
      if (next) next.disabled = !canMove();
    }
    if (announce) root.querySelector("[data-banner-status]").textContent = `Slide ${active + 1} of ${slides.length}: ${slide.headline}`;
    synchronize();
  }

  if (multiple || hasVideo) {
    const options = { signal: listeners.signal };
    if (multiple) root.querySelectorAll("[data-step], [data-slide]").forEach((button) => button.addEventListener("click", () => {
      const index = button.hasAttribute("data-step") ? active + Number(button.dataset.step) : Number(button.dataset.slide);
      render(index, true);
    }, options));
    play.addEventListener("click", () => { playing = !playing; manualPlay = playing; synchronize(); }, options);
    ["pointerenter", "focusin"].forEach((event) => root.addEventListener(event, () => { manualPlay = false; synchronize(); }, options));
    root.addEventListener("pointerleave", synchronize, options);
    root.addEventListener("focusout", () => queueMicrotask(synchronize), options);
    root.addEventListener("keydown", (event) => {
      if (!multiple || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      render(active + (event.key === "ArrowLeft" ? -1 : 1), true);
    }, options);
    document.addEventListener("visibilitychange", synchronize, options);
    motion.addEventListener("change", () => {
      if (motion.matches) {
        playing = false;
        if (video) video.hidden = true;
        if (captions) captions.hidden = true;
      }
      synchronize();
    }, options);
    globalThis.addEventListener?.("pagehide", (event) => {
      stopTimer();
      video?.pause();
      if (!event.persisted) { slideListeners?.abort(); listeners.abort(); }
    }, options);
    globalThis.addEventListener?.("pageshow", synchronize, options);
  }
  root.hidden = false;
  render(0, false);
  document.getElementById("hero-fallback").hidden = true;
}

document.addEventListener("DOMContentLoaded", async () => {
  const banner = document.getElementById("home-banners");
  try {
    const { data } = await api("/api/public/cms/home");
    showSiteNavigation(data.navigation);
    if (banner && data.slides.length) showHomeBanners(banner, data.slides, data.settings);
  } catch {
    // Use the static homepage banner if editorial content is unavailable.
  }
});
