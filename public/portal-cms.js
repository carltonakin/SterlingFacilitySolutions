const cmsViews = {
  pages: { label: "Web Pages", kind: "Page" },
  posts: { label: "Posts and Templates", kind: "Post" },
  banners: { label: "Homepage Banners", kind: "Slide" },
  media: { label: "Media Library" },
  feedback: { label: "Customer Feedback" }
};

const cmsBase = "/api/admin/cms";
const checked = (value) => value ? "checked" : "";
const selectedImage = (images, value, prompt = "Choose an image", kind = "image") =>
  `<option value="">${escapeHtml(prompt)}</option>${optionList(images.filter((row) => row.mimeType?.startsWith(kind + "/")), ({ id }) => id, ({ title }) => title, value)}`;
const bannerEffects = [["none", "None"], ["fade", "Fade"], ["slide_left", "Slide left"], ["slide_right", "Slide right"], ["zoom", "Zoom"]];
const websiteMediaTypes = ["image/jpeg", "image/png", "image/webp", "video/mp4", "video/webm", "text/vtt"];
const websiteMediaAccept = [...websiteMediaTypes, ".vtt"].join(",");
const legacyMediaLimits = { video: 8 * 1024 * 1024, image: 8 * 1024 * 1024, captions: 256 * 1024 };
const effects = (value) => optionList(bannerEffects, ([id]) => id, ([, label]) => label, value);

const putCms = (body) => ({ method: "PUT", body: JSON.stringify(body) });

async function loadCmsView(view, root) {
  if (view === "media") return cmsMediaView(root);
  if (view === "feedback") return cmsFeedbackView(root);
  return cmsEntriesView(view, root, cmsViews[view].kind, { page: 1 });
}

async function cmsEntriesView(view, root, kind, state) {
  const query = new URLSearchParams({ kind, page: state.page ?? 1, q: state.q ?? "" });
  const { data, pagination } = await request(cmsBase + "/entries?" + query);
  root.innerHTML = `<h2>${cmsViews[view].label}</h2>
    ${view === "posts" ? `<div class="portal-pagination"><button type="button" class="button button-small ${kind === "Post" ? "" : "button-secondary"}" data-kind="Post">Posts</button><button type="button" class="button button-small ${kind === "Template" ? "" : "button-secondary"}" data-kind="Template">Templates</button></div>` : ""}
    <form class="data-card portal-form" data-cms-search><label>Search titles<input name="q" type="search" maxlength="120" value="${escapeHtml(state.q)}"></label>
      <div class="portal-pagination"><button type="submit" class="button button-secondary button-small">Search</button><button type="button" class="button button-small" data-new-content>New ${kind.toLowerCase()}</button></div>
    </form>
    <section data-content-list>${table(["Title", "Slug", "Publication", "Last edit"], data.map((row) => `<tr>
      <td><button type="button" class="button button-small button-secondary" data-cms-entry="${row.id}">${escapeHtml(row.title)}</button></td>
      <td>${escapeHtml(row.slug)}</td><td>${chip(row.archivedAt ? "Archived" : row.publishedAt ? "Published" : "Draft")}</td><td>${formatDate(row.updatedAt)}</td></tr>`))}</section>
    <div data-editor></div>${kind === "Slide" ? '<div data-hero-settings></div>' : ""}${kind === "Post" ? '<div data-template-copy></div>' : ""}`;
  const area = $("[data-editor]", root);
  const redraw = () => cmsEntriesView(view, root, kind, state).catch((error) => showAdminError(root, error));
  const open = (id) => cmsEditor(kind, area, id, redraw).catch((error) => { area.textContent = error.message; });
  gridPages($("[data-content-list]", root), state, pagination, redraw);
  $("[data-cms-search]", root).addEventListener("submit", (event) => {
    event.preventDefault();
    state.q = new FormData(event.currentTarget).get("q").trim();
    state.page = 1;
    redraw();
  });
  $("[data-new-content]", root).addEventListener("click", () => open());
  root.querySelectorAll("[data-cms-entry]").forEach((button) => button.addEventListener("click", () => open(button.dataset.cmsEntry)));
  root.querySelectorAll("[data-kind]").forEach((button) => button.addEventListener("click", () =>
    cmsEntriesView(view, root, button.dataset.kind, { page: 1 }).catch((error) => showAdminError(root, error))));
  if (kind === "Slide") await heroSettingsForm($("[data-hero-settings]", root));
  if (kind === "Post") {
    const templates = (await request(cmsBase + "/template-options")).data;
    if (!templates.length) return;
    $("[data-template-copy]", root).innerHTML = `<form class="data-card portal-form" data-copy-template>
      <h3>Create a post from a template</h3><label>Template<select name="template" required><option value="">Select template</option>${optionList(templates, ({ id }) => id, ({ title }) => title)}</select></label>
      <label>Post title<input name="title" maxlength="160" required></label><label>Post slug<input name="slug" pattern="[a-z0-9]+(-[a-z0-9]+)*" maxlength="120" required></label>
      <button class="button" type="submit">Create draft</button><div class="inline-result" role="status"></div></form>`;
    bindOperationForm(root, "[data-copy-template]", async (data) => {
      const row = await request(cmsBase + "/entries/" + data.get("template") + "/copy", jsonRequest({ slug: data.get("slug"), title: data.get("title"), createPost: true }));
      await open(row.data.id);
      return "Post draft created.";
    });
  }
}

async function cmsEditor(kind, root, id, refreshList) {
  const entry = id ? (await request(cmsBase + "/entries/" + id)).data : null;
  const draft = entry?.draft ?? { title: "", slug: "", sortOrder: 0, isActive: true, blocks: [] };
  const knownImages = [draft.imageId, draft.mediaAssetId, draft.mobileImageId, draft.posterAssetId, draft.captionsAssetId,
    draft.featuredImageId, ...(draft.blocks ?? []).map((block) => block.mediaId)].filter(Boolean);
  const imageQuery = new URLSearchParams(knownImages.length ? { ids: [...new Set(knownImages)].join(",") } : {});
  let images = (await request(cmsBase + "/media/options?" + imageQuery)).data;
  const revision = entry?.version;
  const publication = entry?.publishedSlug && ["Page", "Post"].includes(kind)
    ? `<a class="button button-small button-secondary" href="/${kind === "Page" ? "pages" : "posts"}/${escapeHtml(entry.publishedSlug)}">View published ${kind.toLowerCase()}</a>` : "";
  root.innerHTML = `<section class="data-card">
    <h3>${entry ? "Edit " + kind.toLowerCase() : "New " + kind.toLowerCase()}</h3>
    ${entry?.archivedAt ? "<p>This entry is archived.</p>" : `<form class="portal-form" data-editor-form>
      <div class="portal-filter-grid"><label>Title<input name="title" maxlength="160" value="${escapeHtml(draft.title)}" required></label>
      <label>Slug<input name="slug" maxlength="120" pattern="[a-z0-9]+(-[a-z0-9]+)*" value="${escapeHtml(draft.slug)}" required></label></div>
      <label>Find media in the library<input type="search" maxlength="120" data-image-search placeholder="Enter an asset title"></label>
      ${kind === "Slide" ? slideFields(draft, images) : structuredFields(draft, images, kind)}
      <div class="portal-pagination"><button type="submit" class="button">Save draft</button><button class="button button-secondary" type="button" data-cms-preview>Preview draft</button>${publication}</div>
      <div class="inline-result" data-draft-result role="status"></div></form>`}
      ${entry ? `<div class="portal-pagination" data-publication>
        ${entry.archivedAt ? '<button type="button" class="button button-secondary" data-publish-action="Restore">Restore</button>' : `
        ${kind !== "Template" ? '<button type="button" class="button" data-publish-action="Publish">Publish saved draft</button>' : ""}
        ${entry.publishedAt ? '<button type="button" class="button button-secondary" data-publish-action="Unpublish">Unpublish</button>' : ""}
        <button type="button" class="button button-secondary" data-copy-entry>Duplicate</button>
        <button type="button" class="button button-secondary" data-publish-action="Archive">${kind === "Slide" ? "Remove slide" : "Archive"}</button>`}</div>
        <div class="inline-result" data-publication-result role="status"></div><div data-copy-form></div>
        <details><summary>Revision history</summary>${table(["Revision", "Action", "Editor", "Date"], (entry.revisions ?? []).map(({ version, action, editedBy, createdAt }) =>
          `<tr><td>${version}</td><td>${escapeHtml(action)}</td><td>${escapeHtml(editedBy)}</td><td>${formatDate(createdAt)}</td></tr>`))}</details>` : ""}
      <div data-preview-result></div></section>`;

  const form = $("[data-editor-form]", root);
  if (form) {
    if (kind === "Slide") {
      const type = $("[name=mediaType]", form);
      const toggle = () => {
        for (const fields of form.querySelectorAll("[data-slide-type]")) {
          const visible = fields.dataset.slideType === type.value;
          fields.hidden = !visible;
          fields.disabled = !visible;
        }
      };
      type.addEventListener("change", toggle);
      toggle();
      for (const picker of form.querySelectorAll("[data-banner-color-default]")) {
        const useDefault = form.elements.namedItem(picker.name + "Default");
        picker.addEventListener("input", () => { useDefault.checked = false; });
        useDefault.addEventListener("change", () => {
          if (useDefault.checked) picker.value = picker.dataset.bannerColorDefault;
        });
      }
    }
    const blocks = $("[data-blocks]", form);
    if (blocks) {
      const addType = $("[data-block-type]", form);
      const addBlock = (block) => {
        const slot = document.createElement("div");
        slot.className = "cms-block-editor";
        slot.dataset.block = block.type;
        slot.innerHTML = `<h4>${escapeHtml(block.type === "ImagePlaceholder" ? "Image placeholder" : block.type)}</h4>${blockFields(block, images)}
          <div class="portal-pagination"><button class="button button-small button-secondary" type="button" data-up>Move up</button>
            <button class="button button-small button-secondary" type="button" data-down>Move down</button><button class="button button-small button-secondary" type="button" data-remove>Remove</button></div>`;
        $("[data-up]", slot).addEventListener("click", () => { if (slot.previousElementSibling) blocks.insertBefore(slot, slot.previousElementSibling); });
        $("[data-down]", slot).addEventListener("click", () => { if (slot.nextElementSibling) blocks.insertBefore(slot.nextElementSibling, slot); });
        $("[data-remove]", slot).addEventListener("click", () => slot.remove());
        blocks.append(slot);
      };
      (draft.blocks ?? []).forEach(addBlock);
      $("[data-add-block]", form).addEventListener("click", () => addBlock({ type: addType.value }));
    }
    $("[data-image-search]", form).addEventListener("change", async (event) => {
      const lists = [...form.querySelectorAll("[data-media-select]")];
      const params = new URLSearchParams({ q: event.currentTarget.value.trim() });
      const retained = [...new Set(lists.map(({ value }) => value).filter(Boolean))];
      if (retained.length) params.set("ids", retained.join(","));
      await portalAction($("[data-draft-result]", root), async () => {
        images = (await request(cmsBase + "/media/options?" + params)).data;
        lists.forEach((list) => { list.innerHTML = selectedImage(images, list.value, list.options[0].textContent, list.dataset.kind); });
        return "Library search updated.";
      });
    });
    bindOperationForm(root, "[data-editor-form]", async () => {
      const content = readCmsForm(kind, form);
      const row = entry
        ? await request(cmsBase + "/entries/" + entry.id, putCms({ content, version: revision }))
        : await request(cmsBase + "/entries", jsonRequest({ content, kind }));
      await cmsEditor(kind, root, row.data.id, refreshList);
      $("[data-draft-result]", root).textContent = "Draft saved.";
    });
    $("[data-cms-preview]", form).addEventListener("click", () => {
      if (form.reportValidity()) previewCmsDraft(kind, readCmsForm(kind, form), $("[data-preview-result]", root))
        .catch((error) => { $("[data-draft-result]", root).textContent = error.message; });
    });
  }
  root.querySelectorAll("[data-publish-action]").forEach((button) => button.addEventListener("click", async () => {
    const result = $("[data-publication-result]", root);
    await portalAction(result, async () => {
      await request(cmsBase + "/entries/" + entry.id + "/publication", jsonRequest({ action: button.dataset.publishAction, version: revision }));
      await cmsEditor(kind, root, entry.id, refreshList);
      $("[data-publication-result]", root).textContent = "Publication updated.";
    });
  }));
  $("[data-copy-entry]", root)?.addEventListener("click", () => {
    $("[data-copy-form]", root).innerHTML = `<form class="portal-form" data-duplicate>
      <label>Title<input name="title" maxlength="160" required></label><label>Slug<input name="slug" pattern="[a-z0-9]+(-[a-z0-9]+)*" maxlength="120" required></label>
      <button class="button" type="submit">Duplicate as draft</button><div class="inline-result" role="status"></div></form>`;
    bindOperationForm(root, "[data-duplicate]", async (values) => {
      const { data } = await request(cmsBase + "/entries/" + entry.id + "/copy", jsonRequest({ title: values.get("title"), slug: values.get("slug") }));
      await cmsEditor(kind, root, data.id, refreshList);
    });
  });
  const exit = document.createElement("button");
  exit.type = "button";
  exit.className = "button button-small button-secondary";
  exit.textContent = "Refresh content list";
  exit.addEventListener("click", refreshList);
  root.append(exit);
}

function bannerColorField(name, label, value, fallback) {
  return `<div><label>${label} font color<input name="${name}" type="color" data-banner-color-default="${fallback}" value="${escapeHtml(value ?? fallback)}"></label>
    <label class="checkbox-label"><input name="${name}Default" type="checkbox" ${checked(value == null)}> Use default ${label.toLowerCase()} color</label></div>`;
}

function slideFields(draft, images) {
  const image = draft.mediaType !== "Video" ? draft.mediaAssetId ?? draft.imageId : undefined;
  return `<div class="portal-filter-grid"><label>Media type<select name="mediaType">${textOptions(["Image", "Video"], draft.mediaType)}</select></label>
    <label>Display order<input name="sortOrder" type="number" min="0" max="9999" value="${draft.sortOrder ?? 0}" required></label></div>
    <fieldset class="cms-media-fields" data-slide-type="Image"><legend>Image assets</legend>
      <label>Desktop image<select data-media-select name="imageId" required>${selectedImage(images, image)}</select></label></fieldset>
    <fieldset class="cms-media-fields" data-slide-type="Video"><legend>Video assets</legend>
      <label>Video clip<select data-media-select data-kind="video" name="videoId" required>${selectedImage(images, draft.mediaType === "Video" ? draft.mediaAssetId : "", "Choose a video", "video")}</select></label>
      <label>Poster image<select data-media-select name="posterAssetId" required>${selectedImage(images, draft.posterAssetId)}</select></label>
      <label>Captions<select data-media-select data-kind="text" name="captionsAssetId">${selectedImage(images, draft.captionsAssetId, "Choose captions for clips with audio", "text")}</select></label>
      <label>Advance video<select name="videoAdvance">${optionList([["Ended","At the end of playback"],["Timeout","After the display duration"]], ([id]) => id, ([, label]) => label, draft.videoAdvance)}</select></label>
    </fieldset>
    <label>Mobile image or poster (optional)<select data-media-select name="mobileImageId">${selectedImage(images, draft.mobileImageId, "Use the desktop image or poster")}</select></label>
    <label>Accessible image or video description<input name="altText" maxlength="300" value="${escapeHtml(draft.altText)}"></label>
    <label>Headline<input name="headline" maxlength="160" value="${escapeHtml(draft.headline)}" required></label>
    <label>Subheadline<textarea name="subheading" maxlength="400">${escapeHtml(draft.subheading)}</textarea></label>
    <fieldset class="cms-media-fields"><legend>Banner text style</legend>
      <div class="portal-filter-grid">
        ${bannerColorField("headlineColor", "Headline", draft.headlineColor, "#8a6200")}
        <label>Headline font size (px)<input name="headlineSize" type="number" min="32" max="96" value="${escapeHtml(draft.headlineSize)}" placeholder="Site default"></label>
        ${bannerColorField("subheadingColor", "Subheadline", draft.subheadingColor, "#0063ad")}
        <label>Subheadline font size (px)<input name="subheadingSize" type="number" min="16" max="40" value="${escapeHtml(draft.subheadingSize)}" placeholder="Site default"></label>
      </div>
      <p class="portal-help">Sizes scale down on smaller screens. Leave a size blank to use the site default.</p>
    </fieldset>
    <div class="portal-filter-grid"><label>Button label<input name="ctaLabel" maxlength="80" value="${escapeHtml(draft.cta?.label)}" placeholder="Book Online"></label>
    <label>Button URL<input name="ctaUrl" maxlength="1000" value="${escapeHtml(draft.cta?.url)}" placeholder="/book"></label></div>
    <div class="portal-filter-grid">
      <label>Display duration (seconds)<input name="duration" type="number" min="2" max="60" step=".1" value="${draft.durationMs ? draft.durationMs / 1000 : ""}" placeholder="Use the default"></label>
      <label>Transition<select name="transitionEffect"><option value="">Use the default</option>${effects(draft.transitionEffect)}</select></label>
      <label>Text alignment<select name="textAlignment"><option value="">Use the default</option>${textOptions(["Left", "Center", "Right"], draft.textAlignment)}</select></label>
      <label>Overlay color<input name="overlayColor" type="color" value="${draft.overlayColor ?? "#04101d"}"></label>
      <label>Overlay opacity (%)<input name="overlayOpacity" type="number" min="0" max="90" value="${draft.overlayOpacity ?? ""}" placeholder="Use the default"></label>
      <label>Horizontal crop focus (%)<input name="focalX" type="number" min="0" max="100" value="${draft.focalPoint?.x ?? 50}" required></label>
      <label>Vertical crop focus (%)<input name="focalY" type="number" min="0" max="100" value="${draft.focalPoint?.y ?? 50}" required></label>
    </div>
    <label class="checkbox-label"><input type="checkbox" name="isActive" ${checked(draft.isActive)}> Include in the active rotation when published</label>`;
}

function structuredFields(draft, images, kind) {
  return `<div class="portal-filter-grid"><label>Layout<select name="layout">${textOptions(["Standard", "Feature"], draft.layout)}</select></label>
    <label>Featured image<select name="featuredImageId" data-media-select>${selectedImage(images, draft.featuredImageId, "No featured image")}</select></label></div>
    <label>SEO title<input maxlength="160" name="seoTitle" value="${escapeHtml(draft.seoTitle)}"></label>
    <label>SEO description<textarea maxlength="320" name="seoDescription">${escapeHtml(draft.seoDescription)}</textarea></label>
    ${kind !== "Template" ? `<label class="checkbox-label"><input type="checkbox" name="showInNav" ${checked(draft.showInNav)}> Show in site navigation when published</label>` : ""}
    <div data-blocks></div>
    <div class="portal-filter-grid"><label>Content block<select data-block-type>${textOptions(["Heading", "Text", "Image", "Button", ...(kind === "Template" ? ["ImagePlaceholder"] : [])])}</select></label>
      <button class="button button-small button-secondary" type="button" data-add-block>Add block</button></div>`;
}

function blockFields(block, images) {
  switch (block.type) {
    case "Heading": return `<label>Heading<input data-text value="${escapeHtml(block.text)}" maxlength="160" required></label>`;
    case "Text": return `<label>Text<textarea data-text maxlength="8000" rows="4" required>${escapeHtml(block.text)}</textarea></label>`;
    case "Image": return `<label>Image<select data-media-select required>${selectedImage(images, block.mediaId)}</select></label><label>Alt text<input data-alt maxlength="300" value="${escapeHtml(block.altText)}"></label>`;
    case "ImagePlaceholder": return `<label>Placeholder instructions<input data-label maxlength="160" value="${escapeHtml(block.label)}" required></label>`;
    case "Button": return `<label>Button label<input data-label maxlength="80" value="${escapeHtml(block.label)}" required></label><label>Button URL<input data-url maxlength="1000" value="${escapeHtml(block.url)}" required></label>`;
  }
}

function readCmsForm(kind, form) {
  const values = Object.fromEntries(new FormData(form));
  const common = { title: values.title, slug: values.slug };
  if (kind === "Slide") {
    const isVideo = values.mediaType === "Video";
    return { ...common, mediaType: values.mediaType, mediaAssetId: isVideo ? values.videoId : values.imageId, mobileImageId: values.mobileImageId || undefined,
      ...(isVideo ? { posterAssetId: values.posterAssetId, captionsAssetId: values.captionsAssetId || undefined, videoAdvance: values.videoAdvance } : {}),
      altText: values.altText, headline: values.headline, subheading: values.subheading,
      headlineColor: values.headlineColorDefault ? undefined : values.headlineColor,
      headlineSize: values.headlineSize ? Number(values.headlineSize) : undefined,
      subheadingColor: values.subheadingColorDefault ? undefined : values.subheadingColor,
      subheadingSize: values.subheadingSize ? Number(values.subheadingSize) : undefined,
      isActive: values.isActive === "on", sortOrder: Number(values.sortOrder),
      durationMs: values.duration ? Math.round(Number(values.duration) * 1000) : undefined, transitionEffect: values.transitionEffect || undefined,
      overlayColor: values.overlayColor, overlayOpacity: values.overlayOpacity ? Number(values.overlayOpacity) : undefined,
      textAlignment: values.textAlignment || undefined, focalPoint: { x: Number(values.focalX), y: Number(values.focalY) },
      ...(values.ctaLabel || values.ctaUrl ? { cta: { label: values.ctaLabel, url: values.ctaUrl } } : {}) };
  }
  const blocks = [...form.querySelectorAll("[data-block]")].map((block) => {
    const type = block.dataset.block;
    const value = (selector) => $(selector, block).value;
    if (type === "Button") return { type, label: value("[data-label]"), url: value("[data-url]") };
    if (type === "Image") return { type, mediaId: value("[data-media-select]"), altText: value("[data-alt]") };
    if (type === "ImagePlaceholder") return { type, label: value("[data-label]") };
    return { type, text: value("[data-text]") };
  });
  return { ...common, blocks, layout: values.layout, seoTitle: values.seoTitle, seoDescription: values.seoDescription,
    showInNav: values.showInNav === "on", featuredImageId: values.featuredImageId || undefined };
}

async function previewCmsDraft(kind, content, root) {
  const image = (id, alt = "") => id ? `<img class="cms-preview-image" data-private-image="${escapeHtml(id)}" alt="${escapeHtml(alt)}">` : "";
  const button = (label) => `<span class="button">${escapeHtml(label)}</span>`;
  root.innerHTML = `<section class="data-card cms-draft-preview" aria-label="Draft preview">
    <h3>Draft preview</h3>${kind === "Slide" ? '<div data-device-preview></div>' : `<h4>${escapeHtml(content.title)}</h4>${image(content.featuredImageId)}
      <div class="cms-blocks">${content.blocks.map((block) => {
        if (block.type === "Button") return button(block.label);
        if (block.type === "Image") return image(block.mediaId, block.altText);
        if (block.type === "Heading") return `<h4>${escapeHtml(block.text)}</h4>`;
        return `<p>${escapeHtml(block.text ?? block.label)}</p>`;
      }).join("")}</div>`}</section>`;
  loadPrivateImages(root);
  if (kind === "Slide") {
    const { data: settings } = await request(cmsBase + "/hero-settings");
    const isVideo = content.mediaType === "Video";
    const desktop = isVideo ? content.posterAssetId : content.mediaAssetId;
    const style = `--banner-overlay-color:${content.overlayColor};--banner-overlay:${(content.overlayOpacity ?? settings.overlay) / 100};--banner-focal:${content.focalPoint.x}% ${content.focalPoint.y}%`;
    const typography = bannerTypographyStyle(content);
    $("[data-device-preview]", root).innerHTML = ["Desktop", "Mobile"].map((device) => {
      const imageId = device === "Mobile" ? content.mobileImageId ?? desktop : desktop;
      return `<section class="cms-device-preview ${device.toLowerCase()}"><h4>${device} preview</h4>
        <div class="home-banners" data-position="${escapeHtml(content.textAlignment ?? settings.textPosition)}" style="${escapeHtml(style)}">
          <div class="banner-stage"><div class="banner-panel"><picture><img alt="${escapeHtml(content.altText)}" data-private-image="${escapeHtml(imageId)}"></picture>
            <div class="container banner-copy"><div class="banner-copy-inner" style="${typography}"><h3 class="banner-headline">${escapeHtml(content.headline)}</h3>
              ${content.subheading ? `<p>${escapeHtml(content.subheading)}</p>` : ""}${button(content.cta?.label ?? "Book Online")}
            </div></div>
          </div></div>
        </div></section>`;
    }).join("") + (isVideo ? `<h4>Clip preview</h4><video class="cms-preview-video" muted playsinline controls preload="none" data-private-video="${escapeHtml(content.mediaAssetId)}"></video>` : "");
    loadPrivateImages(root);
    loadPrivateVideos(root);
  }
}

async function heroSettingsForm(root) {
  const { data } = await request(cmsBase + "/hero-settings");
  root.innerHTML = `<form class="data-card portal-form" data-hero-form><h3>Banner rotation</h3>
    <div class="portal-filter-grid">
      <label>Transition<select name="transition">${effects(data.transition)}</select></label>
      <label>Image display time (seconds)<input name="interval" type="number" min="2" max="60" step=".1" value="${data.intervalMs / 1000}" required></label>
      <label>Transition duration (milliseconds)<input name="transitionMs" type="number" min="0" max="2000" value="${data.transitionMs}" required></label>
      <label>Text alignment<select name="textPosition">${textOptions(["Left", "Center", "Right"], data.textPosition)}</select></label>
      <label>Dark overlay (%)<input name="overlay" type="number" min="62" max="90" value="${data.overlay}" required></label>
    </div><label class="checkbox-label"><input type="checkbox" name="autoplay" ${checked(data.autoplay)}> Autoplay when motion is allowed</label>
    <label class="checkbox-label"><input type="checkbox" name="loop" ${checked(data.loop)}> Return to the first slide after the last</label>
    <label class="checkbox-label"><input type="checkbox" name="showArrows" ${checked(data.showArrows)}> Show previous and next controls</label>
    <label class="checkbox-label"><input type="checkbox" name="showIndicators" ${checked(data.showIndicators)}> Show slide indicators</label>
    <label class="checkbox-label"><input type="checkbox" name="pauseOnInteraction" ${checked(data.pauseOnInteraction)}> Pause on hover or keyboard focus</label>
    <button class="button" type="submit">Save banner settings</button><div class="inline-result" role="status"></div></form>`;
  bindOperationForm(root, "[data-hero-form]", async (form) => {
    await request(cmsBase + "/hero-settings", putCms({ autoplay: form.has("autoplay"), transition: form.get("transition"),
      textPosition: form.get("textPosition"), overlay: Number(form.get("overlay")), intervalMs: Math.round(Number(form.get("interval")) * 1000),
      transitionMs: Number(form.get("transitionMs")), loop: form.has("loop"), showArrows: form.has("showArrows"),
      showIndicators: form.has("showIndicators"), pauseOnInteraction: form.has("pauseOnInteraction") }));
    return "Banner settings saved.";
  });
}

async function loadPrivateImages(root) {
  for (const img of root.querySelectorAll("[data-private-image]")) {
    const url = cmsBase + "/media/" + encodeURIComponent(img.dataset.privateImage) + "/image?size=small";
    fetch(url, { headers: { Authorization: "Bearer " + sessionStorage.getItem(tokenKey) } }).then(async (response) => {
      if (!response.ok || !img.isConnected) return;
      const objectUrl = URL.createObjectURL(await response.blob());
      img.addEventListener("load", () => URL.revokeObjectURL(objectUrl), { once: true });
      img.addEventListener("error", () => URL.revokeObjectURL(objectUrl), { once: true });
      img.src = objectUrl;
    }).catch(() => { img.alt += " Preview unavailable."; });
  }
}

function loadPrivateVideos(root) {
  for (const video of root.querySelectorAll("[data-private-video]")) {
    const url = cmsBase + "/media/" + encodeURIComponent(video.dataset.privateVideo) + "/asset";
    const controller = new AbortController();
    const observer = new MutationObserver(() => {
      if (!video.isConnected) { controller.abort(); observer.disconnect(); }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    fetch(url, { headers: { Authorization: "Bearer " + sessionStorage.getItem(tokenKey) }, signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error("Video preview unavailable.");
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const objectUrl = URL.createObjectURL(blob);
      controller.signal.addEventListener("abort", () => { video.pause(); URL.revokeObjectURL(objectUrl); }, { once: true });
      video.src = objectUrl;
    }).catch(() => {
      if (video.isConnected) video.replaceWith(document.createTextNode("Video preview unavailable."));
    });
  }
}

const mediaInputFields = (row = {}) => `
  <label>Media title<input name="title" maxlength="160" value="${escapeHtml(row.title)}" required></label>
  <label>Accessible description<input name="altText" maxlength="300" value="${escapeHtml(row.altText)}"></label>`;

async function cmsMediaView(root, state = { page: 1, status: "Active" }) {
  const search = new URLSearchParams({ page: state.page, status: state.status, q: state.q ?? "" });
  if (state.kind) search.set("kind", state.kind);
  const { data, pagination, uploadLimits = legacyMediaLimits } = await request(cmsBase + "/media?" + search);
  const limitNote = `<p class="portal-help">Videos up to ${formatCmsUploadSize(uploadLimits.video)}, images up to ${formatCmsUploadSize(uploadLimits.image)}, captions up to ${formatCmsUploadSize(uploadLimits.captions)}.</p>`;
  root.innerHTML = `<h2>Media Library</h2><form class="data-card portal-form" data-media-create>
    <h3>Upload media</h3>${mediaInputFields()}
    <label>JPEG, PNG, WebP, MP4, WebM or VTT<input name="file" type="file" accept="${websiteMediaAccept}" required></label>
    ${limitNote}
    <button class="button" type="submit">Upload</button><div class="inline-result" role="status"></div></form>
    <form class="data-card portal-form" data-media-filter><div class="portal-filter-grid">
      <label>Search media titles<input name="q" type="search" maxlength="120" value="${escapeHtml(state.q)}"></label>
      <label>Media type<select name="kind"><option value="">All types</option>${optionList([["image","Image"],["video","Video"],["text","Captions"]], ([id]) => id, ([, label]) => label, state.kind)}</select></label>
      <label>Status<select name="status">${textOptions(["Active", "Archived", "All"], state.status)}</select></label>
    </div><button type="submit" class="button button-secondary button-small">Filter library</button></form>
    <div data-media-list>${table(["Preview", "Title", "Dimensions", "Status"], data.map((item) => `<tr>
      <td>${item.mimeType?.startsWith("image/") && !item.isArchived ? `<img class="cms-media-thumb" data-private-image="${item.id}" alt="${escapeHtml(item.altText)}">` : escapeHtml(item.mimeType || "—")}</td>
      <td><button class="button button-secondary button-small" type="button" data-media-id="${item.id}">${escapeHtml(item.title)}</button></td>
      <td>${item.width ? `${item.width} × ${item.height}` : "—"}</td><td>${chip(item.isArchived ? "Archived" : item.mimeType ? "Ready" : "Awaiting upload")}</td></tr>`))}</div>
    <div data-media-detail></div>`;
  const redraw = () => cmsMediaView(root, state).catch((error) => showAdminError(root, error));
  gridPages($("[data-media-list]", root), state, pagination, redraw);
  bindOperationForm(root, "[data-media-create]", async (values) => {
    const file = values.get("file");
    const mime = validateCmsUpload(file, uploadLimits);
    const { data: item } = await request(cmsBase + "/media", jsonRequest({ title: values.get("title"), altText: values.get("altText") }));
    await uploadCmsAsset(item.id, file, mime);
    await redraw();
  });
  $("[data-media-filter]", root).addEventListener("submit", (event) => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    Object.assign(state, { q: values.get("q"), status: values.get("status"), kind: values.get("kind"), page: 1 });
    redraw();
  });
  const objects = new Map(data.map((row) => [row.id, row]));
  root.querySelectorAll("[data-media-id]").forEach((button) => button.addEventListener("click", () => {
    const row = objects.get(button.dataset.mediaId);
    const pane = $("[data-media-detail]", root);
    const assetPreview = row.mimeType?.startsWith("video/")
      ? `<video class="cms-preview-video" controls playsinline muted preload="none" data-private-video="${row.id}" aria-label="${escapeHtml(row.altText || row.title)}"></video>`
      : row.mimeType?.startsWith("image/") ? `<img class="cms-preview-image" data-private-image="${row.id}" alt="${escapeHtml(row.altText)}">` : "";
    pane.innerHTML = `<section class="data-card"><h3>${escapeHtml(row.title)}</h3>
      ${row.isArchived ? "" : assetPreview}
      <form class="portal-form" data-update-image>${mediaInputFields(row)}
        <label class="checkbox-label"><input type="checkbox" name="isArchived" ${checked(row.isArchived)}> Archive asset</label>
        <button class="button" type="submit">Save media details</button><div class="inline-result" role="status"></div></form>
      ${row.isArchived ? "" : `<form class="portal-form" data-replace-image><label>Replacement file<input name="file" type="file" accept="${websiteMediaAccept}" required></label>${limitNote}<button type="submit" class="button button-secondary">Replace asset</button><div class="inline-result" role="status"></div></form>`}</section>`;
    loadPrivateImages(pane);
    loadPrivateVideos(pane);
    bindOperationForm(pane, "[data-update-image]", async (values) => {
      await request(cmsBase + "/media/" + row.id, { method: "PATCH", body: JSON.stringify({ title: values.get("title"), altText: values.get("altText"), isArchived: values.has("isArchived") }) });
      await redraw();
    });
    bindOperationForm(pane, "[data-replace-image]", async (values) => {
      const file = values.get("file");
      await uploadCmsAsset(row.id, file, validateCmsUpload(file, uploadLimits));
      await redraw();
    });
  }));
  loadPrivateImages(root);
}

function formatCmsUploadSize(bytes) {
  return bytes < 1024 * 1024 ? `${Math.floor(bytes / 1024)} KB` : `${Math.floor(bytes * 100 / (1024 * 1024)) / 100} MB`;
}

function validateCmsUpload(file, limits) {
  if (!(file instanceof File) || !file.size) throw new Error("Choose a non-empty media file.");
  const extension = file.name.split(".").pop().toLowerCase();
  const videoMime = extension === "mp4" ? "video/mp4" : extension === "webm" ? "video/webm" : "";
  const reportedType = file.type === "application/octet-stream" ? "" : file.type;
  const mime = extension === "vtt" ? "text/vtt" : reportedType || videoMime;
  if (!websiteMediaTypes.includes(mime)) throw new Error("Choose a JPEG, PNG, WebP, MP4, WebM or VTT file.");
  const kind = mime.startsWith("video/") ? "video" : mime === "text/vtt" ? "captions" : "image";
  if (file.size > limits[kind]) throw new Error(`Choose a ${kind === "captions" ? "caption file" : kind} up to ${formatCmsUploadSize(limits[kind])}.`);
  return mime;
}

async function uploadCmsAsset(id, file, mime) {
  return request(cmsBase + "/media/" + id + "/asset", { method: "PUT", headers: { "Content-Type": mime }, body: file });
}

async function cmsFeedbackView(root) {
  const { data } = await request(cmsBase + "/feedback");
  root.innerHTML = `<h2>Customer Feedback</h2>
    ${table(["Name", "Business", "Type", "Display order", "Publication"], data.map((item) => `<tr>
      <td><button class="button button-small button-secondary" type="button" data-feedback-id="${item.id}">${escapeHtml(item.displayName)}</button></td>
      <td>${escapeHtml(item.companyName || "—")}</td>
      <td>${escapeHtml(item.isSample ? "Illustrative sample" : (item.isPublished ? "Approved customer feedback" : "Customer draft"))}</td><td>${item.sortOrder}</td>
      <td>${chip(item.isPublished ? "Published" : "Draft")}</td></tr>`))}
    <p><button type="button" class="button" data-new-feedback>Add feedback</button></p><div data-feedback-detail></div>`;
  const pane = $("[data-feedback-detail]", root);
  const edit = async (row = {}) => {
    const query = new URLSearchParams(row.portraitId ? { ids: row.portraitId } : {});
    let images = (await request(cmsBase + "/media/options?" + query)).data;
    pane.innerHTML = `<form class="data-card portal-form" data-feedback-form><h3>${row.id ? "Edit feedback" : "Add feedback"}</h3>
      <div class="portal-filter-grid"><label>Customer full name<input name="displayName" minlength="2" maxlength="120" value="${escapeHtml(row.displayName)}" required></label>
      <label>Business name<input name="companyName" maxlength="160" value="${escapeHtml(row.companyName)}"></label>
      <label>Job title or role<input name="jobTitle" maxlength="120" value="${escapeHtml(row.jobTitle)}"></label>
      <label>Customer type<input name="customerType" maxlength="80" value="${escapeHtml(row.customerType)}"></label>
      <label>Find a portrait in the library<input type="search" data-portrait-search maxlength="120"></label>
      <label>Portrait<select name="portraitId">${selectedImage(images, row.portraitId, "No portrait")}</select></label></div>
      <label>Upload a new portrait (optional)<input name="portraitFile" type="file" accept="image/jpeg,image/png,image/webp"></label>
      <label>New portrait description<input name="portraitAlt" maxlength="300"></label>
      <label>Feedback<textarea name="quote" minlength="10" maxlength="1000" required>${escapeHtml(row.quote)}</textarea></label>
      <div class="portal-filter-grid"><label>Rating (optional)<input name="rating" type="number" min="1" max="5" value="${escapeHtml(row.rating)}"></label>
        <label>Display order<input name="sortOrder" type="number" min="0" max="9999" value="${row.sortOrder ?? 0}" required></label></div>
      <label class="checkbox-label"><input type="checkbox" name="isSample" ${checked(row.isSample)}> Label as sample feedback</label>
      <label class="checkbox-label"><input type="checkbox" name="isPublished" ${checked(row.isPublished)}> Publish on the homepage</label>
      <label class="checkbox-label"><input type="checkbox" name="permission"> I have permission to publish these customer details, feedback and portrait.</label>
      <div class="portal-pagination"><button class="button" type="submit">Save feedback</button><button type="button" class="button button-secondary" data-feedback-preview>Preview</button></div>
      <div class="inline-result" role="status"></div></form><div data-feedback-preview-result></div>`;
    const form = $("[data-feedback-form]", pane);
    $("[data-portrait-search]", form).addEventListener("change", (event) => {
      const select = form.elements.portraitId;
      portalAction($("[role=status]", form), async () => {
        const query = new URLSearchParams({ q: event.currentTarget.value.trim() });
        if (select.value) query.set("ids", select.value);
        images = (await request(cmsBase + "/media/options?" + query)).data;
        select.innerHTML = selectedImage(images, select.value, "No portrait");
        return "Portrait list updated.";
      });
    });
    $("[data-feedback-preview]", form).addEventListener("click", () => {
      if (!form.reportValidity()) return;
      const values = new FormData(form);
      const holder = $("[data-feedback-preview-result]", pane);
      const selected = images.find(({ id }) => id === values.get("portraitId"));
      const file = values.get("portraitFile");
      const alt = file?.size ? values.get("portraitAlt") : selected?.altText;
      holder.innerHTML = `<article class="testimonial-card"><h3>Preview</h3>
        ${values.has("isSample") ? '<p class="sample-feedback">Illustrative sample</p>' : ""}
        <div class="feedback-identity">${file?.size || selected ? `<img class="feedback-portrait" alt="${escapeHtml(alt)}" width="64" height="64"
          ${file?.size ? "data-local-portrait" : `data-private-image="${escapeHtml(selected.id)}"`}>` : ""}
          <div class="feedback-author"><strong>${escapeHtml(values.get("displayName"))}</strong>
            <span class="feedback-company">${escapeHtml(values.get("companyName"))}</span><span>${escapeHtml(values.get("jobTitle"))}</span></div>
        </div><blockquote>“${escapeHtml(values.get("quote"))}”</blockquote>
        ${values.get("rating") && !values.has("isSample") ? `<p class="feedback-rating">${escapeHtml(values.get("rating"))} out of 5</p>` : ""}</article>`;
      const local = $("[data-local-portrait]", holder);
      if (local && file.type.startsWith("image/")) {
        const src = URL.createObjectURL(file);
        for (const event of ["load", "error"]) local.addEventListener(event, () => URL.revokeObjectURL(src), { once: true });
        local.src = src;
      }
      loadPrivateImages(holder);
    });
    bindOperationForm(pane, "[data-feedback-form]", async (values) => {
      let portraitId = values.get("portraitId") || null;
      const file = values.get("portraitFile");
      if (file?.size) {
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024) {
          throw new Error("Choose a JPEG, PNG or WebP portrait up to 8 MB.");
        }
        const { data: asset } = await request(cmsBase + "/media", jsonRequest({
          title: String(values.get("displayName")).slice(0, 145) + " portrait", altText: values.get("portraitAlt")
        }));
        await uploadCmsAsset(asset.id, file, file.type);
        portraitId = asset.id;
      }
      const body = { displayName: values.get("displayName"), customerType: values.get("customerType").trim() || null, quote: values.get("quote"),
        jobTitle: values.get("jobTitle").trim() || null, companyName: values.get("companyName").trim() || null, portraitId,
        rating: values.get("rating") ? Number(values.get("rating")) : null, sortOrder: Number(values.get("sortOrder")),
        isSample: values.has("isSample"), isPublished: values.has("isPublished"), permission: values.has("permission") };
      await request(cmsBase + "/feedback" + (row.id ? "/" + row.id : ""), row.id ? putCms(body) : jsonRequest(body));
      await cmsFeedbackView(root);
    });
  };
  const open = (row) => edit(row).catch((error) => { pane.textContent = error.message; });
  $("[data-new-feedback]", root).addEventListener("click", () => open());
  root.querySelectorAll("[data-feedback-id]").forEach((button) =>
    button.addEventListener("click", () => open(data.find(({ id }) => id === button.dataset.feedbackId))));
}
