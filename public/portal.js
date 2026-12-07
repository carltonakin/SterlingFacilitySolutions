const $ = (selector, root = document) => root.querySelector(selector);
const escapeHtml = (value) => String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
const tokenKey = "sterling_access_token";
const escapeText = escapeHtml;

async function request(path, options = {}) {
  const token = sessionStorage.getItem(tokenKey);
  const response = await fetch(path, { ...options, headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) } });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(body?.error?.message || `Request failed (${response.status})`), { code: body?.error?.code });
  return body;
}

function acceptCallbackToken() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const token = fragment.get("access_token");
  if (token) {
    sessionStorage.setItem(tokenKey, token);
    history.replaceState(null, "", location.pathname + location.search);
  }
}

function formatDate(value, includeTime = true) {
  if (!value) return "—";
  return new Date(value).toLocaleString([], includeTime ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" });
}

function money(value, currency = "USD") { return new Intl.NumberFormat("en-US", { style: "currency", currency }).format(Number(value || 0)); }
function chip(value) { return `<span class="status-chip">${escapeHtml(value)}</span>`; }
function table(headers, rows) {
  if (!rows.length) return '<div class="empty-state">No records to show.</div>';
  return `<div class="data-card"><table class="data-table"><thead><tr>${headers.map((header) => `<th>${escapeHtml(header)}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}
function metrics(items) { return `<div class="metric-grid">${items.map(([label, value]) => `<article class="metric-card"><small>${escapeHtml(label)}</small><strong>${escapeHtml(value)}</strong></article>`).join("")}</div>`; }

let role;
let activeView;
let realtimeClient;
let refreshTimer;
let lastSyncAt;
let liveStatus = "Waiting for live updates";

function updateSyncLabel() {
  const current = Date.now();
  const freshness = lastSyncAt ? `Last sync ${new Date(lastSyncAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "Sync pending";
  const status = !navigator.onLine ? "Offline" : lastSyncAt && current - lastSyncAt > 120_000 ? "Stale" : liveStatus;
  $("#sync-time").textContent = `${freshness} · ${status}`;
}

function reconcilePortal() {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { if (activeView && !cmsViews[activeView] && !$("#portal-data").contains(document.activeElement)) loadView(activeView); }, 250);
}

async function connectRealtime() {
  try {
    const { data } = await request("/api/auth/realtime", { method: "POST" });
    if (!data.topics.length || !window.supabase) {
      liveStatus = "Live updates unavailable";
      updateSyncLabel();
      return;
    }
    if (!realtimeClient) {
      realtimeClient = window.supabase.createClient(data.url, data.key, {
        accessToken: async () => sessionStorage.getItem(tokenKey),
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
      });
    }
    for (const channel of realtimeClient.getChannels()) {
      if (!data.topics.includes(channel.topic.replace(/^realtime:/, ""))) await realtimeClient.removeChannel(channel);
    }
    for (const topic of data.topics) {
      if (realtimeClient.getChannels().some((channel) => channel.topic === `realtime:${topic}`)) continue;
      realtimeClient.channel(topic, { config: { private: true } })
        .on("broadcast", { event: "refresh" }, reconcilePortal)
        .subscribe((status) => {
          if (status === "SUBSCRIBED") { liveStatus = "Live"; reconcilePortal(); }
          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") liveStatus = "Live updates interrupted";
          updateSyncLabel();
        });
    }
  } catch {
    liveStatus = "Live updates unavailable";
    updateSyncLabel();
  }
}
const navByRole = {
  Client: [["overview", "Overview"], ["quotes", "Estimates"], ["jobs", "My cleanings"], ["invoices", "Invoices"], ["contracts", "Contracts"]],
  Cleaner: [["roster", "Today’s roster"], ["onboarding", "Onboarding"]],
  Admin: [["overview", "Dashboard"], ["bookings", "Bookings"],
    ...Object.entries(cmsViews).map(([key, value]) => [key, value.label]),
    ["notifications", "Notification Settings"], ["jobs", "Dispatch"], ["requests", "Schedule requests"], ["leads", "CRM leads"],
    ["invoices", "Billing"], ["agreements", "Agreements"], ["staff", "Staff"], ["settings", "Service settings"]]
};

async function showPortal(authProfile) {
  role = authProfile.roles.includes("Admin") ? "Admin" : authProfile.roles.includes("Cleaner") ? "Cleaner" : "Client";
  const views = authProfile.staff && !authProfile.roles.includes("Admin") && authProfile.staff.approvalStatus !== "Approved"
    ? [["onboarding", "Staff onboarding"], ...navByRole.Client]
    : navByRole[role];
  $("#login-view").hidden = true;
  $("#portal-view").hidden = false;
  $("#portal-role").textContent = `${role} portal`;
  $("#portal-title").textContent = `Welcome${authProfile.profile?.firstName ? `, ${authProfile.profile.firstName}` : " back"}`;
  $("#portal-subtitle").textContent = role === "Admin" ? "A live view of jobs, staffing, sales and balances." : role === "Cleaner" ? "Your assigned work and onboarding progress." : "Your cleanings, requests, agreements and billing.";
  updateSyncLabel();
  const nav = $("#portal-nav");
  const initialView = role === "Admin" && savedBookingLink() ? "bookings" : views[0][0];
  nav.innerHTML = views.map(([key, label]) => `<button type="button" data-view="${key}"${key === initialView ? ' class="active" aria-current="page"' : ""}>${label}</button>`).join("");
  nav.querySelectorAll("button").forEach((button) => button.addEventListener("click", () => {
    nav.querySelectorAll("button").forEach((item) => {
      item.classList.toggle("active", item === button);
      if (item === button) item.setAttribute("aria-current", "page");
      else item.removeAttribute("aria-current");
    });
    loadView(button.dataset.view);
  }));
  await loadView(initialView);
  connectRealtime();
  setInterval(() => { connectRealtime(); if (liveStatus !== "Live") reconcilePortal(); }, 60_000);
  setInterval(updateSyncLabel, 15_000);
  addEventListener("online", () => { reconcilePortal(); connectRealtime(); });
  addEventListener("offline", updateSyncLabel);
}

async function loadView(view) {
  activeView = view;
  const shell = $("#portal-data");
  const root = document.createElement("div");
  shell.className = "loading-state";
  shell.replaceChildren(root);
  root.textContent = "Loading secure records…";
  try {
    if (role === "Cleaner" || view === "onboarding") await loadCleaner(view, root);
    else if (role === "Admin") await loadAdmin(view, root);
    else await loadClient(view, root);
    if (root.isConnected) {
      shell.className = "";
      lastSyncAt = Date.now();
      updateSyncLabel();
    }
  } catch (error) {
    if (root.isConnected) shell.className = "empty-state";
    root.textContent = error.message;
  }
}

async function loadClient(view, root) {
  if (view === "overview") {
    const { data } = await request("/api/client/dashboard").catch((error) => {
      if (error.code !== "CLIENT_NOT_LINKED") throw error;
      return {};
    });
    if (!data) {
      root.innerHTML = '<section class="data-card"><h2>Your account</h2><p>Open Estimates to see quotes saved with your sign-in email. Your cleanings and billing will appear once a client record is linked.</p><button class="button" type="button">View estimates</button></section>';
      $("button", root).addEventListener("click", () => $('#portal-nav [data-view="quotes"]').click());
      return;
    }
    root.innerHTML = metrics([["Upcoming", data.upcomingJobs.length], ["Completed", data.history.length], ["Pending changes", data.pendingChanges], ["Recent invoices", data.invoiceCount]]) + `<section class="data-card"><h2>Next cleanings</h2>${data.upcomingJobs.length ? data.upcomingJobs.map((job) => `<p><strong>${escapeHtml(job.reference)}</strong> · ${formatDate(job.scheduledStart)} · ${chip(job.status)}</p>`).join("") : '<p class="empty-state">No upcoming cleanings.</p>'}</section>`;
    return;
  }
  if (view === "quotes") {
    const { data } = await request("/api/client/quotes");
    root.innerHTML = `<h2>Saved estimates</h2>${table(["Reference", "Service", "Estimated total", "Expires", "Status", "Download"], data.map((quote) => {
      let status = quote.status;
      if (status === "Estimated") {
        status = quote.requiresAssessment ? "Assessment required" : "Estimated";
        if (new Date(quote.expiresAt) <= new Date()) status = "Expired";
      }
      return `<tr><td>${escapeHtml(quote.reference)}</td><td>${escapeHtml(quote.serviceType)} · ${escapeHtml(quote.serviceLevel)}</td><td>${money(quote.total, quote.currency)}</td><td>${formatDate(quote.expiresAt, false)}</td><td>${chip(status)}</td><td><button class="button button-small" type="button" data-quote="${escapeHtml(quote.reference)}">Estimate PDF</button></td></tr>`;
    }))}<div class="inline-result" role="status"></div>`;
    const result = $("[role=status]", root);
    root.querySelectorAll("[data-quote]").forEach((button) => button.addEventListener("click", () => portalAction(result, async () => {
      const { quote } = button.dataset;
      await downloadPortalPdf(`/api/quotes/${encodeURIComponent(quote)}/pdf`, `${quote}.pdf`);
      return "Estimate downloaded.";
    })));
    return;
  }
  if (view === "jobs") {
    const [{ data: jobs }, { data: changes }] = await Promise.all([request("/api/client/jobs"), request("/api/client/schedule-requests")]);
    root.innerHTML = `<h2>My cleanings</h2>${table(["Reference", "Scheduled", "Status", "Summary"], jobs.map((job) =>
      `<tr><td>${escapeHtml(job.reference)}</td><td>${formatDate(job.scheduledStart)}</td><td>${chip(job.status)}</td><td>${escapeHtml(job.serviceSummary || "—")}</td></tr>`
    ))}
    <section class="data-card"><h2>Request a schedule change</h2>
      <form id="change-request" class="portal-form">
        <label>Cleaning<select name="jobId" required><option value="">Select a cleaning</option>${jobs.filter((job) => ["Assigned", "Scheduled"].includes(job.status) && new Date(job.scheduledStart) > new Date()).map((job) =>
          `<option value="${escapeHtml(job.id)}">${escapeHtml(job.reference)} · ${formatDate(job.scheduledStart)}</option>`
        ).join("")}</select></label>
        <label>Preferred start time<input type="datetime-local" name="start" required></label>
        <label>Reason<textarea name="reason" minlength="5" maxlength="1000" required></textarea></label>
        <button class="button" type="submit">Send change request</button>
        <div class="inline-result" role="status"></div>
      </form>
    </section>
    <h2>Schedule change history</h2>
    ${table(["Requested time", "Status", "Decision", "Actions"], changes.map((change) =>
      `<tr><td>${formatDate(change.requestedStart)}</td><td>${chip(change.status)}</td><td>${escapeHtml(change.decisionReason || "—")}</td><td>${change.status === "Pending" ? `<button class="button button-small" type="button" data-withdraw="${escapeHtml(change.id)}">Withdraw</button>` : "—"}</td></tr>`
    ))}`;
    const form = $("#change-request", root);
    const result = $("[role=status]", form);
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const values = new FormData(form);
      const job = jobs.find(({ id }) => id === values.get("jobId"));
      const start = new Date(values.get("start"));
      const duration = new Date(job.scheduledEnd) - new Date(job.scheduledStart);
      await portalAction(result, async () => {
        await request("/api/client/schedule-requests", jsonRequest({ jobId: job.id, requestedStart: start.toISOString(), requestedEnd: new Date(start.getTime() + duration).toISOString(), reason: values.get("reason") }));
        await loadView("jobs");
      });
    });
    root.querySelectorAll("[data-withdraw]").forEach((button) => button.addEventListener("click", () =>
      portalAction(result, async () => {
        await request(`/api/client/schedule-requests/${button.dataset.withdraw}/withdraw`, { method: "POST" });
        await loadView("jobs");
      })
    ));
    return;
  }
  if (view === "invoices") {
    const { data } = await request("/api/client/invoices");
    root.innerHTML = `<h2>Invoices</h2>${table(["Invoice", "Issued", "Due", "Total", "Balance", "Status", "Download"], data.map((invoice) => `<tr><td>${escapeHtml(invoice.invoiceNumber)}</td><td>${formatDate(invoice.issuedAt, false)}</td><td>${formatDate(invoice.dueAt, false)}</td><td>${money(invoice.total, invoice.currency)}</td><td>${money(invoice.balance.balance, invoice.currency)}</td><td>${chip(invoice.balance.overdue ? `${invoice.balance.status} · Overdue` : invoice.balance.status)}</td><td><button class="button button-small" type="button" data-invoice="${escapeHtml(invoice.id)}">Invoice PDF</button></td></tr>`))}
      <form class="data-card portal-form"><h2>Billing statement</h2>
        <label>Start date<input type="date" name="from" required></label>
        <label>End date<input type="date" name="to" required></label>
        <button class="button" type="submit">Download statement PDF</button><div class="inline-result" role="status"></div>
      </form>`;
    const result = $("[role=status]", root);
    root.querySelectorAll("[data-invoice]").forEach((button) => button.addEventListener("click", () => {
      portalAction(result, async () => { await downloadPortalPdf(`/api/client/invoices/${button.dataset.invoice}/pdf`, "invoice.pdf"); return "Invoice downloaded."; });
    }));
    $("form", root).addEventListener("submit", (event) => {
      event.preventDefault();
      const dates = new FormData(event.currentTarget);
      portalAction(result, async () => {
        const from = new Date(`${dates.get("from")}T00:00:00`);
        const to = new Date(`${dates.get("to")}T23:59:59.999`);
        if (from > to) throw new Error("The end date must be on or after the start date.");
        const query = new URLSearchParams({ from: from.toISOString(), to: to.toISOString(), format: "pdf" });
        await downloadPortalPdf(`/api/client/statements?${query}`, "billing-statement.pdf");
        return "Statement downloaded.";
      });
    });
    return;
  }
  const { data } = await request("/api/client/contracts");
  root.innerHTML = `<h2>Contracts</h2><div id="contract-action" class="inline-result" role="status"></div>${table(["Reference", "Version", "Status", "Action"], data.map((contract) => {
    const action = contract.status === "Sent" ? `<button class="button button-small" type="button" data-sign="${escapeHtml(contract.id)}">Review and sign</button>`
      : contract.hasDocument ? `<button class="button button-small" type="button" data-download="${escapeHtml(contract.id)}">Download agreement</button>` : "—";
    return `<tr><td>${escapeHtml(contract.reference)}</td><td>${escapeHtml(contract.templateVersion)}</td><td>${chip(contract.status)}</td><td>${action}</td></tr>`;
  }))}<div id="contract-details"></div>`;
  root.querySelectorAll("[data-sign]").forEach((button) => button.addEventListener("click", () =>
    showSignatureForm(data.find(({ id }) => id === button.dataset.sign), $("#contract-details", root))
  ));
  root.querySelectorAll("[data-download]").forEach((button) => button.addEventListener("click", () =>
    portalAction($("#contract-action"), async () => {
      const { data: document } = await request(`/api/client/contracts/${button.dataset.download}/document`);
      location.assign(document.url);
    })
  ));
}

function jsonRequest(body) {
  return { method: "POST", body: JSON.stringify(body) };
}

async function downloadPortalPdf(path, filename) {
  const response = await fetch(path, { headers: { Authorization: `Bearer ${sessionStorage.getItem(tokenKey)}` } });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error?.message || "The PDF is unavailable.");
  }
  const url = URL.createObjectURL(await response.blob());
  const download = document.createElement("a");
  download.href = url;
  download.download = filename;
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

async function portalAction(result, action) {
  result.classList.remove("error");
  result.textContent = "Saving…";
  try {
    const message = await action();
    result.textContent = typeof message === "string" ? message : "Saved.";
  } catch (error) {
    result.classList.add("error");
    result.textContent = error.message;
  }
}

function showSignatureForm(contract, target, onSign = async (payload) => {
  await request(`/api/client/contracts/${contract.id}/sign`, jsonRequest(payload));
  await loadView("contracts");
}) {
  target.innerHTML = `<section class="data-card">
    <h2>Agreement ${escapeText(contract.reference)}</h2>
    <p class="contract-copy">${escapeText(contract.renderedBody)}</p>
    <form class="portal-form">
      <label>Full legal name<input name="signerName" autocomplete="name" maxlength="200" required></label>
      <p class="portal-help">Draw your signature on the pad or choose “Use typed signature.”</p>
      <canvas class="signature-pad" width="768" height="225" aria-label="Draw your signature here"></canvas>
      <div class="signature-actions">
        <button class="button button-small" type="button" data-clear>Clear signature</button>
        <button class="button button-small" type="button" data-type>Use typed signature</button>
      </div>
      <label class="checkbox-label"><input type="checkbox" name="consent" required> I consent to using an electronic signature and agree to this contract's terms.</label>
      <button class="button" type="submit">Sign agreement</button>
      <div class="inline-result" role="status"></div>
    </form></section>`;
  const form = $("form", target);
  const canvas = $("canvas", target);
  const context = canvas.getContext("2d");
  const status = $("[role=status]", form);
  let drawing = false;
  let signed = false;
  const position = (event) => {
    const bounds = canvas.getBoundingClientRect();
    return [(event.clientX - bounds.left) * canvas.width / bounds.width, (event.clientY - bounds.top) * canvas.height / bounds.height];
  };
  canvas.addEventListener("pointerdown", (event) => {
    drawing = true;
    canvas.setPointerCapture(event.pointerId);
    context.lineWidth = 4;
    context.lineCap = "round";
    context.beginPath();
    context.moveTo(...position(event));
  });
  canvas.addEventListener("pointermove", (event) => {
    if (!drawing) return;
    context.lineTo(...position(event));
    context.stroke();
    signed = true;
  });
  canvas.addEventListener("lostpointercapture", () => { drawing = false; });
  const clear = () => {
    context.clearRect(0, 0, canvas.width, canvas.height);
    signed = false;
  };
  $("[data-clear]", form).addEventListener("click", clear);
  $("[data-type]", form).addEventListener("click", () => {
    const name = form.elements.signerName.value.trim();
    if (name.length < 2) { status.textContent = "Enter your full name first."; return; }
    clear();
    context.font = "italic 52px Georgia";
    context.fillText(name, 40, 125, canvas.width - 80);
    signed = true;
    status.textContent = "Typed signature added.";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!signed) { status.textContent = "Add your signature first."; return; }
    const submit = $('button[type="submit"]', form);
    submit.disabled = true;
    try {
      await portalAction(status, () => onSign({
        signerName: form.elements.signerName.value, consent: form.elements.consent.checked,
        signatureData: canvas.toDataURL("image/png")
      }));
    } finally {
      submit.disabled = false;
    }
  });
  form.elements.signerName.focus();
}

async function loadAdmin(view, root) {
  if (cmsViews[view]) return loadCmsView(view, root);
  if (view === "bookings") return onlineBookingsView(root);
  if (view === "overview") {
    const { data } = await request("/api/admin/dashboard");
    const jobTotal = data.jobs.reduce((sum, item) => sum + item._count._all, 0);
    const cards = [
      ["Jobs", jobTotal, "jobs"], ["Active cleaners", data.activeCleaners, "staff"],
      ["Pending schedule requests", data.pendingChanges, "requests"], ["Outstanding balances", money(data.outstandingBalance), "invoices"],
      ["Overdue balances", money(data.overdueBalance), "invoices", "Overdue"]
    ];
    root.innerHTML = `<div class="metric-grid">${cards.map(([label, value, view, filter]) => `<button type="button" class="metric-card portal-drill" data-drill="${view}" data-filter="${filter || ""}"><small>${escapeHtml(label)}</small><strong>${escapeHtml(value)}</strong></button>`).join("")}</div>
      <div class="data-card"><h2>Job status</h2><div class="mobile-action-grid">${data.jobs.map((item) => `<button type="button" class="button button-small button-secondary" data-drill="jobs" data-filter="${escapeHtml(item.status)}">${escapeHtml(item.status)} · ${item._count._all}</button>`).join("") || '<p class="empty-state">No jobs.</p>'}</div></div>
      <div class="data-card"><h2>Lead pipeline</h2><div class="mobile-action-grid">${data.leads.map((item) => `<button type="button" class="button button-small button-secondary" data-drill="leads" data-filter="${escapeHtml(item.stage)}">${escapeHtml(item.stage)} · ${item._count._all}</button>`).join("") || '<p class="empty-state">No leads.</p>'}</div></div>
      <h2>Recent payments</h2>${table(["Date", "Method", "Amount", "Entry"], data.recentPayments.map((entry) => `<tr><td>${formatDate(entry.paidAt, false)}</td><td>${escapeHtml(entry.method)}</td>
        <td>${money(entry.amount, entry.currency)}</td><td>${escapeHtml(entry.status === "Recorded" ? "Manual payment recorded" : entry.status)}</td></tr>`))}`;
    root.querySelectorAll("[data-drill]").forEach((button) => button.addEventListener("click", () => {
      const target = button.dataset.drill;
      if (adminViews[target]) Object.assign(adminViews[target], {
        filters: button.dataset.filter ? { [target === "leads" ? "stage" : "status"]: button.dataset.filter } : {}, page: 1, mode: "list"
      });
      const navButton = $(`[data-view="${target}"]`, $("#portal-nav"));
      navButton?.click();
      navButton?.focus();
    }));
    return;
  }
  if (view === "jobs") {
    return dispatchView(root);
  }
  if (view === "requests") {
    const { data } = await request("/api/admin/schedule-requests");
    root.innerHTML = `<h2>Schedule change requests</h2>${table(["Requested", "Previous", "New", "Reason", "Status"], data.map((item) => `<tr><td>${formatDate(item.createdAt)}</td><td>${formatDate(item.previousStart)}</td><td>${formatDate(item.requestedStart)}</td><td>${escapeHtml(item.reason)}</td><td>${chip(item.status)}</td></tr>`))}
      ${data.filter(({ status }) => status === "Pending").map((item) => `<form class="data-card portal-form" data-decision="${escapeHtml(item.id)}"><h2>Review ${formatDate(item.requestedStart)}</h2>
        <label>Decision<select name="decision"><option>Approved</option><option>Rejected</option></select></label>
        <label>Decision reason<input name="reason" minlength="2" maxlength="1000" required></label>
        <button class="button" type="submit">Save schedule decision</button>
        <div class="inline-result" role="status"></div>
      </form>`).join("")}`;
    root.querySelectorAll("[data-decision]").forEach((form) => form.addEventListener("submit", (event) => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      portalAction($("[role=status]", form), async () => {
        await request(`/api/admin/schedule-requests/${form.dataset.decision}/decision`, jsonRequest(values));
        await loadView("requests");
      });
    }));
    return;
  }
  if (view === "leads") {
    return crmView(root);
  }
  if (view === "invoices") {
    return billingView(root);
  }
  if (view === "agreements") {
    return agreementOperationsView(root);
  }
  if (view === "notifications") return notificationOperationsView(root);
  if (view === "settings") return serviceSettingsView(root);
  return staffOperationsView(root);
}

async function loadCleaner(view, root) {
  if (view === "onboarding") {
    const { data } = await request("/api/cleaner/onboarding");
    const progress = new Map(data.progress.map((item) => [item.taskId, item]));
    root.innerHTML = metrics([["Progress", `${data.staff.onboardingPercent}%`], ["Approval", data.staff.approvalStatus]]) + `<div class="data-card"><h2>Onboarding checklist</h2>
      ${data.tasks.map((task) => {
        const status = progress.get(task.id)?.status || "Pending";
        return `<p>${chip(status)} <strong>${escapeHtml(task.label)}</strong>
          ${task.resourceUrl ? `<a class="button button-secondary button-small" href="${escapeHtml(task.resourceUrl)}" target="_blank" rel="noopener noreferrer">Open training material</a>` : ""}
          ${status !== "Completed" && task.resourceUrl && ["SOP_ACK", "SAFETY_VIDEO"].includes(task.code) ? `<button type="button" class="button button-small" data-onboarding="${escapeHtml(task.id)}">Confirm completion</button>` : ""}</p>
          ${task.description ? `<p class="portal-help">${escapeHtml(task.description)}</p>` : ""}`;
      }).join("")}<div class="inline-result" role="status"></div></div>`;
    root.querySelectorAll("[data-onboarding]").forEach((button) => button.addEventListener("click", () => {
      portalAction($("[role=status]", root), async () => {
        await request(`/api/cleaner/onboarding/${button.dataset.onboarding}/complete`, { method: "POST" });
        await loadView("onboarding");
      });
    }));
    if (["Pending", "Approved"].includes(data.staff.approvalStatus)) {
      const docs = document.createElement("div");
      const agreements = document.createElement("div");
      root.append(agreements, docs);
      await Promise.all([staffDocumentsView(docs), ownStaffAgreementsView(agreements)]);
    }
    return;
  }
  const { data } = await request("/api/cleaner/roster");
  const properties = new Map(data.properties.map((property) => [property.id, property]));
  root.innerHTML = metrics([["Today’s jobs", data.jobs.length], ["Approval", data.staff.approvalStatus], ["Onboarding", `${data.staff.onboardingPercent}%`]]) + `<div class="data-card"><h2>Today’s route</h2>${data.jobs.length ? data.jobs.map((job) => { const property = properties.get(job.propertyId); return `<article><p><strong>${formatDate(job.scheduledStart)} · ${escapeHtml(property?.label || job.reference)}</strong><br>${escapeHtml(property ? `${property.address1}, ${property.city}, ${property.region} ${property.postalCode}` : "Address unavailable")}<br>${chip(job.status)}</p><div class="mobile-action-grid"><button class="button button-small" type="button" data-status="${job.id}:En Route">En route</button><button class="button button-small" type="button" data-status="${job.id}:Arrived">Arrived</button><button class="button button-small" type="button" data-status="${job.id}:In Progress">Start work</button><button class="button button-small" type="button" data-status="${job.id}:Completed">Complete</button></div></article>`; }).join('<hr style="border:0;border-top:1px solid var(--line);margin:1.5rem 0">') : '<p class="empty-state">No jobs assigned today.</p>'}</div>`;
  root.querySelectorAll("[data-status]").forEach((button) => button.addEventListener("click", async () => {
    const [jobId, status] = button.dataset.status.split(":");
    button.disabled = true;
    try { await request(`/api/cleaner/jobs/${jobId}/status`, { method: "POST", body: JSON.stringify({ status }) }); await loadCleaner("roster", root); } catch (error) { alert(error.message); button.disabled = false; }
  }));
  if (data.mapLinksEnabled) {
    const routes = cleanerRouteLinks(data.jobs.filter(({ status }) => status !== "Completed"), properties);
    if (routes.length) {
      const map = document.createElement("section");
      map.className = "data-card";
      map.innerHTML = `<h2>Route map</h2><p class="portal-help">Opening a route shares its destination addresses with Google Maps.</p>${routes.map((url, index) =>
        `<p><a class="button button-secondary button-small" href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">Open ${routes.length > 1 ? `route segment ${index + 1}` : "route"} in Google Maps</a></p>`).join("")}`;
      root.append(map);
    }
  }
  const details = document.createElement("section");
  details.className = "data-card";
  details.innerHTML = '<h2>Job tools</h2>';
  if (data.jobs.length) {
    const menu = document.createElement("select");
    menu.setAttribute("aria-label", "Select an assigned job");
    menu.innerHTML = '<option value="">Select an assigned job</option>' + data.jobs.map((job) =>
      `<option value="${escapeHtml(job.id)}">${escapeHtml(job.reference)}</option>`
    ).join("");
    details.append(menu);
    const controls = document.createElement("div");
    details.append(controls);
    menu.addEventListener("change", () => {
      controls.replaceChildren();
      if (menu.value) loadJobTools(menu.value, controls).catch((error) => { controls.textContent = error.message; });
    });
    root.append(details);
  }
}

function cleanerRouteLinks(jobs, properties) {
  const stops = jobs.map(({ propertyId }) => {
    const property = properties.get(propertyId);
    if (!property) return undefined;
    if (property.latitude != null && property.longitude != null) return `${property.latitude},${property.longitude}`;
    return [property.address1, property.city, property.region, property.postalCode].filter(Boolean).join(", ");
  }).filter(Boolean);
  const links = [];
  for (let offset = 0; offset < stops.length; offset += 4) {
    const group = stops.slice(offset, offset + 4);
    const url = new URL("https://www.google.com/maps/dir/");
    const destination = group.pop();
    url.search = new URLSearchParams({ api: "1", destination, travelmode: "driving" });
    if (offset > 0) url.searchParams.set("origin", stops[offset - 1]);
    if (group.length) url.searchParams.set("waypoints", group.join("|"));
    links.push(url);
  }
  return links;
}

async function loadJobTools(jobId, target) {
  const { data } = await request(`/api/cleaner/jobs/${jobId}`);
  const property = data.property;
  target.innerHTML = `
    <h3>Property notes</h3>
    <p>${escapeHtml(property?.accessNotes || "No access notes recorded.")}</p>
    ${property?.petNotes ? `<p>${escapeHtml(property.petNotes)}</p>` : ""}
    ${data.specialRequests ? `<h3>Special requests</h3><p class="contract-copy">${escapeHtml(data.specialRequests)}</p>` : ""}
    ${data.locationSharingAvailable ? `<form id="location-share" class="portal-form">
      <h3>Share your current location</h3>
      <p>Dispatch receives one location update for this job. It expires from dispatch after 15 minutes.</p>
      <label class="checkbox-label"><input type="checkbox" name="consent" required> Share this location with dispatch</label>
      <button class="button" type="submit">Share current location</button><div class="inline-result" role="status"></div>
    </form>` : ""}
    <h3>Checklist</h3>
    ${data.items.map((item) => `<label class="checkbox-label"><input type="checkbox" data-checklist="${escapeHtml(item.id)}" ${item.completedAt ? "checked" : ""} ${data.job.status === "In Progress" ? "" : "disabled"}> ${escapeHtml(item.label)}</label>`).join("") || "<p>No checklist is assigned.</p>"}
    <form id="clock-form" class="portal-form">
      <h3>Time clock</h3>
      <p>Location is requested once per clock event to verify your distance from the job. If location is unavailable, add a note for your supervisor.</p>
      <label class="checkbox-label"><input name="locationConsent" type="checkbox"> Share my location for this clock event</label>
      <label>Exception reason<textarea name="exceptionReason" maxlength="1000"></textarea></label>
      <div class="mobile-action-grid"><button name="eventType" value="ClockIn" class="button" type="submit">Clock in</button><button name="eventType" value="ClockOut" class="button" type="submit">Clock out</button></div>
    </form>
    <form id="picture-form" class="portal-form">
      <h3>Job photo</h3>
      <label>Purpose<select name="mediaType"><option>Before</option><option>After</option><option>Issue</option></select></label>
      <label>Photo<input type="file" accept="image/jpeg,image/png,image/webp" name="photo" required></label>
      <button class="button" type="submit">Upload for review</button>
    </form>
    <div class="inline-result" role="status"></div>
  `;
  const status = $("[role=status]", target);
  const locationForm = $("#location-share", target);
  const jobStatus = $(":scope > [role=status]", target);
  if (locationForm) bindOperationForm(target, "#location-share", async () => {
    if (!navigator.geolocation) throw new Error("This device cannot share its location.");
    const point = await new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ latitude: coords.latitude, longitude: coords.longitude, accuracyMeters: coords.accuracy }),
      () => reject(new Error("Location permission was denied or a location was unavailable.")),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 }
    ));
    const { data } = await request(`/api/cleaner/jobs/${jobId}/location`, jsonRequest({ consent: true, ...point }));
    return `Location shared at ${formatDate(data.observedAt)}.`;
  });
  target.querySelectorAll("[data-checklist]").forEach((checkbox) => checkbox.addEventListener("change", () => {
    portalAction(jobStatus || status, async () => {
      try { await request(`/api/cleaner/jobs/${jobId}/checklist/${checkbox.dataset.checklist}`, jsonRequest({ complete: checkbox.checked })); }
      catch (error) { checkbox.checked = !checkbox.checked; throw error; }
    });
  }));
  const clockKeys = new Map();
  $("#clock-form", target).addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const eventType = event.submitter.value;
    const locationConsent = form.elements.locationConsent.checked;
    portalAction(jobStatus || status, async () => {
      let location = {};
      if (locationConsent && navigator.geolocation) {
        location = await new Promise((resolve) => navigator.geolocation.getCurrentPosition(({ coords }) => resolve({
          latitude: coords.latitude, longitude: coords.longitude, accuracyMeters: coords.accuracy
        }), () => resolve({}), { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 }));
      }
      if (!clockKeys.has(eventType)) clockKeys.set(eventType, crypto.randomUUID());
      const result = await request("/api/cleaner/time-clock", jsonRequest({
        jobId, eventType, locationConsent, ...location, idempotencyKey: clockKeys.get(eventType),
        exceptionReason: form.elements.exceptionReason.value.trim() || undefined
      }));
      if (result.requiresSupervisorReview) return "Clock event sent for supervisor review.";
    });
  });
  const photoForm = $("#picture-form", target);
  let uploadId = crypto.randomUUID();
  photoForm.addEventListener("change", () => { uploadId = crypto.randomUUID(); });
  photoForm.addEventListener("submit", (event) => {
    event.preventDefault();
    portalAction(jobStatus || status, async () => {
      const file = photoForm.elements.photo.files[0];
      const { data: upload } = await request(`/api/cleaner/jobs/${jobId}/media-upload`, jsonRequest({
        uploadId, fileName: file.name, mimeType: file.type, sizeBytes: file.size, mediaType: photoForm.elements.mediaType.value
      }));
      if (upload.signedUrl) {
        const body = new FormData();
        body.append("cacheControl", "0");
        body.append("", file);
        const result = await fetch(upload.signedUrl, { method: "PUT", body, headers: { "x-upsert": "false" } });
        if (!result.ok && result.status !== 409) throw new Error("The photo upload was interrupted or rejected.");
      }
      await request(`/api/cleaner/jobs/${jobId}/media/${upload.mediaId}/complete`, { method: "POST" });
      photoForm.reset();
      uploadId = crypto.randomUUID();
    });
  });
}

async function initialize() {
  acceptCallbackToken();
  $("#sign-out").addEventListener("click", async () => {
    if (sessionStorage.getItem(tokenKey)?.startsWith("local-admin.")) {
      await request("/api/auth/local-password", { method: "DELETE" }).catch(() => {});
    }
    sessionStorage.removeItem(tokenKey);
    location.reload();
  });
  const localPasswordRoute = "/api/auth/local-password";
  const local = await request(localPasswordRoute).then(({ data }) => data.available).catch(() => false);
  try {
    const config = await request("/api/public/config");
    if (!config.integrations.authentication) {
      $("#auth-notice").hidden = false;
      $("#auth-notice").textContent = local ? "Use local administrator sign-in to access the dashboard on this computer." : "Email sign-in requires Supabase configuration.";
      $("#login-form").hidden = local;
    }
  } catch { /* Login request will show actionable failure. */ }
  if (sessionStorage.getItem(tokenKey)) {
    try { await showPortal((await request("/api/auth/profile")).data); return; }
    catch { sessionStorage.removeItem(tokenKey); }
  }
  $("#login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const result = $("#login-result");
    result.textContent = "Sending secure link…";
    result.classList.remove("error");
    try {
      const response = await request("/api/auth/magic-link", { method: "POST", body: JSON.stringify({ email: new FormData(event.target).get("email") }) });
      result.textContent = response.message;
    } catch (error) { result.textContent = error.message; result.classList.add("error"); }
  });
  const demo = $("#demo-sign-in");
  const form = $("#demo-login-form");
  const passwordRoute = local ? localPasswordRoute : "/api/auth/demo-password";
  if (local) {
    $("summary", demo).textContent = "Local administrator sign-in";
    demo.hidden = false;
    demo.open = true;
  } else {
    request(passwordRoute).then(({ data }) => { demo.hidden = !data.available; }).catch(() => {});
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    portalAction($("#demo-login-result"), async () => {
      const { data } = await request(passwordRoute, jsonRequest(values));
      form.reset();
      sessionStorage.setItem(tokenKey, data.accessToken);
      try { await showPortal((await request("/api/auth/profile")).data); }
      catch (error) { sessionStorage.removeItem(tokenKey); throw error; }
    });
  });
}

document.addEventListener("DOMContentLoaded", initialize);
