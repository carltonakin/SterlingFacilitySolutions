const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escapeHtml = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const type = response.headers.get("content-type") || "";
  const body = type.includes("application/json") ? await response.json() : null;
  if (!response.ok) throw Object.assign(new Error(body?.error?.message || `Request failed (${response.status})`), { code: body?.error?.code });
  return body;
}

function formObject(form) {
  const values = Object.fromEntries(new FormData(form).entries());
  return values;
}

function setResult(element, message, error = false) {
  element.textContent = message;
  element.classList.toggle("error", error);
}

function initializeNavigation() {
  const toggle = $(".nav-toggle");
  const nav = $(".primary-nav");
  toggle?.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") !== "true";
    toggle.setAttribute("aria-expanded", String(open));
    nav?.classList.toggle("open", open);
  });
  $$('a[href^="#"]', nav).forEach((link) => link.addEventListener("click", () => {
    nav?.classList.remove("open");
    toggle?.setAttribute("aria-expanded", "false");
  }));
  addEventListener("scroll", () => $("[data-header]")?.classList.toggle("scrolled", scrollY > 12), { passive: true });
}

function initializeReveal() {
  const elements = $$(".reveal");
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) {
    elements.forEach((element) => element.classList.add("visible"));
    return;
  }
  const observer = new IntersectionObserver((entries) => entries.forEach((entry) => {
    if (entry.isIntersecting) { entry.target.classList.add("visible"); observer.unobserve(entry.target); }
  }), { threshold: .12 });
  elements.forEach((element) => observer.observe(element));
}

async function loadServices() {
  const grid = $("#services-grid");
  if (!grid) return;
  const pageMap = {
    "commercial-office-cleaning": "/services/commercial-office-cleaning.html",
    "residential-deep-cleaning": "/services/residential-deep-cleaning.html",
    "move-in-move-out": "/services/move-in-move-out.html",
    "specialized-add-ons": "/services/specialized-add-ons.html"
  };
  try {
    const { data } = await api("/api/public/services");
    const icons = ["⌂", "✦", "↺", "+"];
    grid.innerHTML = data.map((service, index) => {
      const page = pageMap[service.slug];
      const target = page ?? "/book?service=" + encodeURIComponent(service.slug);
      return `<article class="service-card"><span class="service-icon" aria-hidden="true">${icons[index % icons.length]}</span><h3>${escapeHtml(service.name)}</h3><p>${escapeHtml(service.summary)}</p><a href="${target}">${page ? "Explore service" : "Book Online"}</a></article>`;
    }).join("");
  } catch (error) {
    grid.innerHTML = `<div class="empty-proof">${escapeHtml(error.message)}</div>`;
  }
}

async function loadTestimonials() {
  const root = $("#testimonials");
  if (!root) return;
  try {
    const { data } = await api("/api/public/testimonials");
    if (!data.length) return;
    root.innerHTML = data.map((item) => `<article class="testimonial-card">
      ${item.isSample ? '<p class="sample-feedback">Illustrative sample</p>' : ""}
      <div class="feedback-identity">
        ${item.portrait ? `<img class="feedback-portrait" src="/api/public/cms/media/${encodeURIComponent(item.portrait.id)}?size=small" width="64" height="64" alt="${escapeHtml(item.portrait.altText)}" loading="lazy" decoding="async">` : ""}
        <div class="feedback-author"><strong>${escapeHtml(item.displayName)}</strong>
          ${item.companyName ? `<span class="feedback-company">${escapeHtml(item.companyName)}</span>` : ""}
          ${item.jobTitle || item.customerType ? `<span>${escapeHtml(item.jobTitle || item.customerType)}</span>` : ""}</div>
      </div>
      <blockquote>“${escapeHtml(item.quote)}”</blockquote>
      ${item.rating && !item.isSample ? `<p class="feedback-rating">${item.rating} out of 5</p>` : ""}
    </article>`).join("");
  } catch { /* Keep the honest empty state. */ }
}

let allFaqs = [];
function renderFaqs(items) {
  const root = $("#faq-list");
  if (!root) return;
  root.innerHTML = items.length ? items.map((faq, index) => `<article class="accordion-item"><h3><button class="accordion-button" type="button" aria-expanded="false" aria-controls="faq-panel-${index}">${escapeHtml(faq.question)}<span aria-hidden="true">+</span></button></h3><div id="faq-panel-${index}" class="accordion-panel" hidden>${escapeHtml(faq.answer)}</div></article>`).join("") : '<div class="empty-state">No matching questions.</div>';
  $$(".accordion-button", root).forEach((button) => button.addEventListener("click", () => {
    const expanded = button.getAttribute("aria-expanded") === "true";
    button.setAttribute("aria-expanded", String(!expanded));
    $(`#${button.getAttribute("aria-controls")}`).hidden = expanded;
  }));
}

async function loadFaqs() {
  try { allFaqs = (await api("/api/public/faqs")).data; renderFaqs(allFaqs); } catch (error) { $("#faq-list").textContent = error.message; }
  $("#faq-search")?.addEventListener("input", (event) => {
    const query = event.target.value.toLowerCase();
    renderFaqs(allFaqs.filter((item) => `${item.question} ${item.answer} ${item.category}`.toLowerCase().includes(query)));
  });
}

function initializeContact() {
  const form = $("#contact-form");
  if (!form) return;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    const raw = formObject(form);
    const result = $("#contact-result");
    setResult(result, "Sending…");
    try {
      const response = await api("/api/public/contact", { method: "POST", body: JSON.stringify({ name: raw.name, email: raw.email, ...(raw.phone ? { phone: raw.phone } : {}), message: raw.message, consent: Boolean(raw.consent), website: raw.website || "" }) });
      setResult(result, response.message); form.reset();
    } catch (error) { setResult(result, error.message, true); }
  });
}

async function loadBusinessDetails() {
  const root = $("#business-details");
  if (!root) return;
  try {
    const config = await api("/api/public/config");
    const { business } = config;
    const items = [["Operating hours", business.hours], ["Phone", business.phone], ["Email", business.email], ["Address", business.address]];
    for (const [name, value] of items) {
      if (!value) continue;
      const label = document.createElement("dt");
      const detail = document.createElement("dd");
      label.textContent = name;
      detail.textContent = value;
      root.append(label, detail);
    }
    root.hidden = !root.childElementCount;
    initializeGoogleReviews(config);
  } catch { /* The contact form remains available. */ }
}

function initializeStaffApplication() {
  const form = $("#application-form");
  if (!form) return;
  const status = $("[role=status]", form);
  const button = $('button[type="submit"]', form);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    button.disabled = true;
    setResult(status, "Submitting application…");
    try {
      const payload = Object.fromEntries([...new FormData(form)].filter(([, value]) => value !== ""));
      await api("/api/public/staff-applications", { method: "POST", body: JSON.stringify(payload) });
      form.reset();
      setResult(status, "Your application has been received.");
    } catch (error) {
      setResult(status, error.message, true);
    } finally {
      button.disabled = false;
    }
  });
}

function initializeGoogleReviews(config) {
  if (!config.integrations.reviews || !$("#google-review-section")) return;
  const root = $("#google-review-section");
  root.hidden = false;
  const button = $("#load-google-reviews");
  const result = $("#google-review-results");
  button.addEventListener("click", async () => {
    button.disabled = true;
    result.textContent = "Loading reviews…";
    try {
      const { data } = await api("/api/public/google-reviews");
      const link = (href, label) => href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>` : escapeHtml(label);
      const cards = data.reviews.map((review) => {
        const author = review.authorAttribution;
        const visited = review.visitDate ? new Date(review.visitDate.year, review.visitDate.month - 1, 1).toLocaleDateString([], { year: "numeric", month: "long" }) : null;
        const translated = review.text?.languageCode && review.originalText?.languageCode && review.text.languageCode !== review.originalText.languageCode;
        return `<article class="testimonial-card">
          <div class="review-author">${author.photoUri ? `<img loading="lazy" width="40" height="40" src="${escapeHtml(author.photoUri)}" alt="">` : ""}<strong>${link(author.uri, author.displayName)}</strong></div>
          <small>${review.rating} out of 5${visited ? ` · Visited ${escapeHtml(visited)}` : ""}</small>
          ${review.text?.text ? `<p>${escapeHtml(review.text.text)}</p>` : ""}
          ${translated ? '<p class="portal-help">Translated by Google. The original is available on Google Maps.</p>' : ""}
          ${link(review.googleMapsUri, "Read on Google Maps")}
        </article>`;
      });
      result.innerHTML = `<p class="google-attribution" translate="no">Google Maps</p>
        <p class="portal-help">Ordered by relevance by Google. <a href="https://support.google.com/contributionpolicy/answer/7400114" target="_blank" rel="noopener noreferrer">Google Maps review policy</a></p>
        <div class="testimonial-grid">${cards.join("") || '<p>No reviews were returned for this listing.</p>'}</div>
        ${data.attributions.map(({ provider, providerUri }) => `<p class="portal-help">${link(providerUri, provider)}</p>`).join("")}
        ${data.listing ? `<p>${link(data.listing, "See the business listing on Google Maps")}</p>` : ""}`;
      button.hidden = true;
    } catch (error) {
      result.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}

async function loadPortfolio() {
  const root = $("#portfolio-comparisons");
  if (!root) return;
  try {
    const { data } = await api("/api/public/portfolio");
    if (!data.length) return;
    root.innerHTML = data.map((item) => {
      const path = `/api/public/portfolio/${encodeURIComponent(item.id)}`;
      const title = escapeHtml(item.title);
      return `<figure class="comparison-card">
        <div class="comparison-stage">
          <img class="comparison-after" src="${path}/after" loading="lazy" alt="After: ${title}">
          <img class="comparison-before" src="${path}/before" loading="lazy" alt="Before: ${title}">
          <span class="comparison-label before-label">Before</span><span class="comparison-label after-label">After</span>
          <span class="comparison-marker" aria-hidden="true"></span>
        </div>
        <figcaption><strong>${title}</strong>${item.caption ? `<p>${escapeHtml(item.caption)}</p>` : ""}</figcaption>
        <label class="comparison-control">Compare before and after<input type="range" min="0" max="100" value="50" aria-label="Percentage of before photo shown for ${title}"></label>
      </figure>`;
    }).join("");
    root.querySelectorAll(".comparison-card").forEach((card) => {
      const slider = $("input", card);
      slider.addEventListener("input", () => $(".comparison-stage", card).style.setProperty("--split", `${slider.value}%`));
    });
    $("#portfolio").hidden = false;
  } catch { /* Keep the gallery hidden until approved work is available. */ }
}

document.addEventListener("DOMContentLoaded", () => {
  initializeNavigation(); initializeReveal(); initializeContact(); initializeStaffApplication();
  loadServices(); loadTestimonials(); loadFaqs(); loadBusinessDetails(); loadPortfolio();
  $$('[data-year]').forEach((element) => { element.textContent = String(new Date().getFullYear()); });
});
