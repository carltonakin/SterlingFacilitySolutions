const jobTransitions = {
  Scheduled: ["Cancelled"],
  Assigned: ["En Route", "Cancelled"],
  "En Route": ["Arrived", "Cancelled"],
  Arrived: ["In Progress", "Cancelled"],
  "In Progress": ["Completed", "Cancelled"]
};
const leadTransitions = {
  "New Quote": ["Contacted", "Booked"], Contacted: ["Booked"], Booked: ["Completed"], Completed: []
};
const adminViews = { jobs: {}, leads: {}, invoices: {}, notifications: { filters: { status: "Failed" } } };

function optionList(records, valueOf, labelOf, selected) {
  return records.map((record) => {
    const value = valueOf(record);
    return `<option value="${escapeHtml(value)}"${value === selected ? " selected" : ""}>${escapeHtml(labelOf(record))}</option>`;
  }).join("");
}

function textOptions(values, selected) {
  return optionList(values, (value) => value, (value) => value, selected);
}

function gridPages(section, filters, pagination, callback) {
  if (pagination.total <= pagination.pageSize) return;
  const nav = document.createElement("nav");
  nav.className = "portal-pagination";
  nav.setAttribute("aria-label", "Result pages");
  const pageCount = Math.ceil(pagination.total / pagination.pageSize);
  nav.innerHTML = `<button type="button" class="button button-secondary button-small" data-step="-1" ${pagination.page <= 1 ? "disabled" : ""}>Previous</button>
    <span>Page ${pagination.page} of ${pageCount}</span>
    <button type="button" class="button button-secondary button-small" data-step="1" ${pagination.page >= pageCount ? "disabled" : ""}>Next</button>`;
  nav.querySelectorAll("[data-step]").forEach((button) => button.addEventListener("click", () => {
    filters.page = pagination.page + Number(button.dataset.step);
    callback();
  }));
  section.append(nav);
}

function filterValue(form) {
  return Object.fromEntries([...new FormData(form)].filter(([, value]) => value));
}

function endOfDeviceDay(value, end = false) {
  const time = end ? "23:59:59.999" : "00:00:00";
  return new Date(`${value}T${time}`).toISOString();
}

function localDayInput(value) {
  return [value.getFullYear(), String(value.getMonth() + 1).padStart(2, "0"), String(value.getDate()).padStart(2, "0")].join("-");
}

function bindOperationForm(root, selector, callback) {
  const form = $(selector, root);
  if (!form) return;
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = $('button[type="submit"]', form);
    const status = $("[role=status]", form);
    button.disabled = true;
    try {
      await portalAction(status, () => callback(new FormData(form, event.submitter)));
    } finally {
      button.disabled = false;
    }
  });
}

function showAdminError(root, error) {
  const status = $("[data-admin-error]", root);
  if (status) {
    status.textContent = error.message;
    status.classList.add("error");
  }
}

async function dispatchView(root) {
  const state = adminViews.jobs;
  const filters = state.filters ?? {};
  const mode = state.mode ?? "list";
  const query = new URLSearchParams({ ...filters, page: String(state.page ?? 1) });
  const startOfWeek = new Date(`${filters.from || localDayInput(new Date())}T12:00:00`);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(startOfWeek);
    date.setDate(date.getDate() + index);
    return date;
  });
  if (filters.from) query.set("from", endOfDeviceDay(filters.from));
  if (filters.to) query.set("to", endOfDeviceDay(filters.to, true));
  if (mode === "calendar") {
    query.set("from", endOfDeviceDay(localDayInput(startOfWeek)));
    const lastDay = localDayInput(days[6]);
    query.set("to", endOfDeviceDay(filters.to && filters.to < lastDay ? filters.to : lastDay, true));
  }
  const [{ data, pagination }, { data: options }] = await Promise.all([
    request(`/api/admin/jobs?${query}`), request("/api/admin/dispatch/options")
  ]);
  const staffName = new Map(options.staff.map(({ id, name }) => [id, name]));
  const staffOptions = optionList(options.staff, ({ id }) => id, ({ name }) => name, filters.staffId);
  const rows = data.map((job) => `<tr>
    <td><button class="button button-secondary button-small" data-job="${escapeHtml(job.id)}" type="button">${escapeHtml(job.reference)}</button></td>
    <td>${escapeHtml(job.clientName)}</td><td>${formatDate(job.scheduledStart)}</td><td>${chip(job.status)}</td>
    <td>${escapeHtml(job.assignments.map(({ staffId }) => staffName.get(staffId) || "Staff").join(", ") || "Unassigned")}</td>
    <td>${formatDate(job.statusUpdatedAt)}</td>
  </tr>`);
  const grouped = new Map();
  for (const job of data) {
    const day = new Date(job.scheduledStart).toDateString();
    if (!grouped.has(day)) grouped.set(day, []);
    grouped.get(day).push(job);
  }
  const calendar = `<div class="portal-pagination"><button class="button button-secondary button-small" type="button" data-week="-7">Previous week</button>
    <button class="button button-secondary button-small" type="button" data-week="7">Next week</button></div>
    ${days.map((date) => {
      const day = date.toDateString();
      const jobs = grouped.get(day) ?? [];
      return `<section class="data-card"><h3>${escapeHtml(day)}</h3>
    <ul class="appointment-list">${jobs.map((job) => `<li><button class="button button-secondary button-small" data-job="${escapeHtml(job.id)}" type="button">${escapeHtml(job.reference)}</button>
      <span>${formatDate(job.scheduledStart)} · ${escapeHtml(job.clientName)}</span>${chip(job.status)}</li>`).join("")}</ul>
      ${jobs.length ? "" : '<p class="portal-help">No appointments on this date.</p>'}</section>`;
    }).join("")}`;
  root.innerHTML = `<h2>Dispatch</h2>
    <form class="data-card portal-form" data-filters>
      <div class="portal-filter-grid">
        <label>From<input type="date" name="from" value="${escapeHtml(filters.from)}"></label>
        <label>Through<input type="date" name="to" value="${escapeHtml(filters.to)}"></label>
        <label>Client<select name="clientId"><option value="">All clients</option>${optionList(options.clients, ({ id }) => id, ({ name }) => name, filters.clientId)}</select></label>
        <label>Cleaner<select name="staffId"><option value="">All cleaners</option>${staffOptions}</select></label>
        <label>Job status<select name="status"><option value="">All statuses</option>${textOptions([...Object.keys(jobTransitions), "Completed", "Cancelled"], filters.status)}</select></label>
        <label>View<select name="mode">${textOptions(["list", "calendar"], mode)}</select></label>
      </div>
      <p class="portal-help">Dates and times use this device’s time zone.</p>
      <button class="button button-small" type="submit">Apply filters</button>
    </form>
    <div data-admin-error class="inline-result" role="status"></div>
    <div data-list>${mode === "calendar" ? calendar : table(["Reference", "Client", "Start", "Status", "Cleaner", "Last update"], rows)}</div>
    <div data-detail></div>
    <section class="data-card"><h3>Clock exceptions</h3>
      <button type="button" class="button button-secondary button-small" data-clock-queue>View pending exceptions</button>
      <div data-clock-detail></div>
    </section>`;
  const redraw = () => dispatchView(root).catch((error) => showAdminError(root, error));
  gridPages($("[data-list]", root), state, pagination, redraw);
  root.querySelectorAll("[data-week]").forEach((button) => button.addEventListener("click", () => {
    const date = new Date(startOfWeek);
    date.setDate(date.getDate() + Number(button.dataset.week));
    const { to: _end, ...rest } = filters;
    Object.assign(state, { filters: { ...rest, from: localDayInput(date) }, page: 1, job: undefined });
    redraw();
  }));
  $("[data-filters]", root).addEventListener("submit", (event) => {
    event.preventDefault();
    const { mode, ...fields } = filterValue(event.currentTarget);
    if (fields.from && fields.to && fields.from > fields.to) { showAdminError(root, new Error("The end date must be on or after the start date.")); return; }
    Object.assign(state, { mode, filters: fields, page: 1, job: undefined });
    redraw();
  });
  const detail = $("[data-detail]", root);
  const open = (id, focus = false) => {
    const frame = document.createElement("div");
    detail.replaceChildren(frame);
    state.job = id;
    jobDetail(id, options.staff, frame).then(() => {
      if (focus) $("h3", frame)?.focus();
    }).catch((error) => { frame.textContent = error.message; });
  };
  root.querySelectorAll("[data-job]").forEach((button) => button.addEventListener("click", () => open(button.dataset.job, true)));
  if (state.job) open(state.job);
  $("[data-clock-queue]", root).addEventListener("click", () => {
    const target = $("[data-clock-detail]", root);
    clockExceptionQueue(target).catch((error) => { target.textContent = error.message; });
  });
}

async function clockExceptionQueue(root) {
  const endpoint = "/api/admin/dispatch/clock-exceptions";
  const { data } = await request(endpoint);
  root.innerHTML = data.length ? data.map((item) => `<form class="portal-form" data-clock-exception="${escapeHtml(item.id)}">
    <h4>${escapeHtml(item.eventType)} · ${formatDate(item.occurredAt)} · ${chip(item.validation)}</h4>
    <p>${escapeHtml(item.exceptionReason)}</p><label>Decision<select name="decision"><option>Approved</option><option>Rejected</option></select></label>
    <label>Reason<input name="reason" minlength="3" maxlength="500" required></label>
    <button type="submit" class="button">Save exception decision</button><div class="inline-result" role="status"></div>
  </form>`).join("") : '<p>No pending clock exceptions.</p>';
  root.querySelectorAll("[data-clock-exception]").forEach((form) => form.addEventListener("submit", (event) => {
    event.preventDefault();
    portalAction($("[role=status]", form), async () => {
      await request(`${endpoint}/${form.dataset.clockException}`, jsonRequest(Object.fromEntries(new FormData(form))));
      await clockExceptionQueue(root);
    });
  }));
}

async function jobDetail(id, staff, root) {
  const path = `/api/admin/jobs/${id}`;
  const [{ data }, { data: media }, { data: portfolio }] = await Promise.all([request(path), request(`${path}/media`), request(`${path}/portfolio`)]);
  const { job, client, property, assignments, checklists, items, history, clockEvents, locations, specialRequests } = data;
  const staffName = new Map(staff.map(({ id, name }) => [id, name]));
  const canAssign = ["Scheduled", "Assigned"].includes(job.status);
  const statusChoices = jobTransitions[job.status] ?? [];
  const approvedBefore = media.filter((item) => item.mediaType === "Before" && item.status === "Approved");
  const approvedAfter = media.filter((item) => item.mediaType === "After" && item.status === "Approved");
  root.innerHTML = `<section class="data-card dispatch-detail">
    <h3 tabindex="-1">${escapeHtml(job.reference)} · ${escapeHtml(client?.name)}</h3>
    <p>${formatDate(job.scheduledStart)} to ${formatDate(job.scheduledEnd)} · ${chip(job.status)}</p>
    <div class="portal-filter-grid">
      <div><h4>Property</h4><p>${escapeHtml(property?.label || "Property")}: ${escapeHtml([property?.address1, property?.city, property?.region, property?.postalCode].filter(Boolean).join(", "))}</p></div>
      <div><h4>Assigned cleaners</h4><p>${escapeHtml(assignments.map(({ staffId, isLead }) => (staffName.get(staffId) || "Staff") + (isLead ? " (lead)" : "")).join(", ") || "Unassigned")}</p></div>
    </div>
    ${specialRequests ? `<h4>Special requests</h4><p class="contract-copy">${escapeHtml(specialRequests)}</p>` : ""}
    <div class="portal-filter-grid">
      ${canAssign ? `<form class="portal-form" data-assignment>
        <h4>Assign or replace a cleaner</h4>
        <label>Cleaner<select name="staffId" required><option value="">Select cleaner</option>${optionList(staff, ({ id }) => id, ({ name }) => name)}</select></label>
        <label>Replace existing cleaner<select name="replaceStaffId"><option value="">Add to the crew</option>${optionList(assignments, ({ staffId }) => staffId, ({ staffId }) => staffName.get(staffId) || "Staff")}</select></label>
        <label class="checkbox-label"><input type="checkbox" name="isLead"> Set as lead cleaner</label>
        <button class="button" type="submit">Save assignment</button><div role="status" class="inline-result"></div>
      </form>` : ""}
      ${statusChoices.length ? `<form class="portal-form" data-job-status>
        <h4>Update status</h4>
        <label>Status<select name="status">${textOptions(statusChoices)}</select></label>
        <label>Reason<input name="reason" maxlength="500" placeholder="Required for cancellation"></label>
        <button class="button" type="submit">Save job status</button><div role="status" class="inline-result"></div>
      </form>` : ""}
      <form class="portal-form" data-access>
        <h4>Restricted property notes</h4>
        <label>Access notes<textarea name="accessNotes" maxlength="2000">${escapeHtml(property?.accessNotes)}</textarea></label>
        <label>Pet notes<textarea name="petNotes" maxlength="1000">${escapeHtml(property?.petNotes)}</textarea></label>
        <div class="portal-filter-grid">
          <label>Property latitude<input name="latitude" type="number" step=".0000001" min="-90" max="90" value="${escapeHtml(property?.latitude)}"></label>
          <label>Property longitude<input name="longitude" type="number" step=".0000001" min="-180" max="180" value="${escapeHtml(property?.longitude)}"></label>
        </div>
        <label>Geofence radius (metres)<input name="geofenceMeters" type="number" min="25" max="3000" value="${escapeHtml(property?.geofenceMeters ?? 150)}" required></label>
        <button class="button" type="submit">Save access notes</button><div role="status" class="inline-result"></div>
      </form>
      ${statusChoices.length ? `<form class="portal-form" data-checklist>
        <h4>Add a job checklist</h4>
        <label>Title<input name="title" required maxlength="200"></label>
        <label>Tasks, one per line<textarea name="items" required maxlength="15000"></textarea></label>
        <button class="button" type="submit">Add checklist</button><div role="status" class="inline-result"></div>
      </form>` : ""}
    </div>
    <h4>Checklists</h4>
    ${checklists.map((checklist) => `<p><strong>${escapeHtml(checklist.title)}</strong></p><ul>${items.filter(({ checklistId }) => checklistId === checklist.id).map((item) => `<li>${escapeHtml(item.label)} · ${item.completedAt ? "Complete" : "Open"}</li>`).join("")}</ul>`).join("") || '<p>No checklists.</p>'}
    <h4>Job history</h4>${table(["Status", "Time", "Reason"], history.map((item) => `<tr><td>${chip(item.toStatus)}</td><td>${formatDate(item.createdAt)}</td><td>${escapeHtml(item.reason || "—")}</td></tr>`))}
    <h4>Clock events</h4>${table(["Event", "Time", "Validation"], clockEvents.map((item) => `<tr><td>${escapeHtml(item.eventType)}</td><td>${formatDate(item.occurredAt)}</td><td>${chip(item.validation)}</td></tr>`))}
    <h4>Cleaner location updates</h4>
    <div data-location-grid>${table(["Cleaner", "Shared at", "Coordinates", "Accuracy"], locations.map((point) => `<tr data-observed-at="${escapeHtml(point.observedAt)}">
      <td>${escapeHtml(staffName.get(point.staffId) || "Cleaner")}</td><td>${formatDate(point.observedAt)}</td>
      <td>${Number(point.latitude).toFixed(5)}, ${Number(point.longitude).toFixed(5)}</td><td>±${Math.round(point.accuracyMeters)} m</td></tr>`))}</div>
    <h4>Job photos</h4><div class="inline-result" data-media-status role="status"></div>
    ${table(["Photo", "Received", "Review", "Actions"], media.map((item) => `<tr><td>${escapeHtml(item.mediaType)}</td><td>${formatDate(item.createdAt)}</td><td>${chip(item.status)}</td>
      <td><button type="button" class="button button-small button-secondary" data-photo="${escapeHtml(item.id)}">Download</button>
      ${item.status === "PendingReview" ? `<button type="button" class="button button-small" data-review-photo="${escapeHtml(item.id)}" data-decision="Approved">Approve</button> <button type="button" class="button button-small button-secondary" data-review-photo="${escapeHtml(item.id)}" data-decision="Rejected">Reject</button>` : ""}</td></tr>`))}
    ${approvedBefore.length && approvedAfter.length ? `<form class="portal-form" data-publish-portfolio>
      <h4>Public before-and-after comparison</h4>
      <p class="portal-help">Use only photos and captions cleared for public use. Check the images for visible personal details first.</p>
      <div class="portal-filter-grid">
        <label>Before photo<select name="beforeId">${optionList(approvedBefore, ({ id }) => id, ({ createdAt }) => formatDate(createdAt))}</select></label>
        <label>After photo<select name="afterId">${optionList(approvedAfter, ({ id }) => id, ({ createdAt }) => formatDate(createdAt))}</select></label>
      </div>
      <label>Public title<input name="title" minlength="3" maxlength="140" required value="${escapeHtml(portfolio?.title)}"></label>
      <label>Public caption<textarea name="caption" maxlength="350">${escapeHtml(portfolio?.caption)}</textarea></label>
      <label class="checkbox-label"><input type="checkbox" name="permission" required> I verified the owner’s permission to publish these copies and caption.</label>
      <button type="submit" class="button">Publish comparison</button><div role="status" class="inline-result"></div>
    </form>` : ""}
    ${portfolio?.isPublished ? '<p><button type="button" class="button button-small button-secondary" data-withdraw-portfolio>Withdraw public comparison</button></p><div class="inline-result" role="status" data-withdraw-message></div>' : ""}
  </section>`;
  const save = async (suffix, values, method = "POST") => {
    await request(`${path}/${suffix}`, { ...jsonRequest(values), method });
    await jobDetail(id, staff, root);
  };
  for (const row of root.querySelectorAll("[data-observed-at]")) {
    const remaining = Math.max(0, new Date(row.dataset.observedAt).getTime() + 15 * 60_000 - Date.now());
    setTimeout(() => { if (row.isConnected) row.replaceChildren(Object.assign(document.createElement("td"), { colSpan: 4, textContent: "Location update expired." })); }, remaining);
  }
  bindOperationForm(root, "[data-assignment]", (form) => save("assignments", {
    staffId: form.get("staffId"), replaceStaffId: form.get("replaceStaffId") || undefined, isLead: form.has("isLead")
  }));
  bindOperationForm(root, "[data-job-status]", (form) => save("status", { status: form.get("status"), reason: form.get("reason").trim() || undefined }));
  bindOperationForm(root, "[data-access]", (form) => save("property-access", {
    accessNotes: form.get("accessNotes").trim() || null, petNotes: form.get("petNotes").trim() || null,
    latitude: form.get("latitude") ? Number(form.get("latitude")) : undefined,
    longitude: form.get("longitude") ? Number(form.get("longitude")) : undefined,
    geofenceMeters: Number(form.get("geofenceMeters"))
  }, "PATCH"));
  bindOperationForm(root, "[data-checklist]", (form) => save("checklists", {
    title: form.get("title"), items: form.get("items").split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  }));
  bindOperationForm(root, "[data-publish-portfolio]", (form) => save("portfolio", {
    beforeId: form.get("beforeId"), afterId: form.get("afterId"), title: form.get("title"),
    caption: form.get("caption").trim() || undefined, publicationPermission: form.has("permission")
  }));
  $("[data-withdraw-portfolio]", root)?.addEventListener("click", () => {
    portalAction($("[data-withdraw-message]", root), () => save("portfolio/withdraw", {}, "PATCH"));
  });
  root.querySelectorAll("[data-photo]").forEach((button) => button.addEventListener("click", async () => {
    await portalAction($("[data-media-status]", root), async () => {
      const { data } = await request(`${path}/media/${button.dataset.photo}/download`);
      location.assign(data.url);
      return "Download started.";
    });
  }));
  root.querySelectorAll("[data-review-photo]").forEach((button) => button.addEventListener("click", () => {
    portalAction($("[data-media-status]", root), () => save(`media/${button.dataset.reviewPhoto}/review`, { status: button.dataset.decision }));
  }));
}

async function crmView(root) {
  const state = adminViews.leads;
  const filters = state.filters ?? {};
  const query = new URLSearchParams({ ...filters, page: String(state.page ?? 1) });
  const [{ data, pagination }, { data: owners }] = await Promise.all([
    request(`/api/admin/leads?${query}`), request("/api/admin/leads/owners")
  ]);
  const ownerById = new Map(owners.map(({ id, email }) => [id, email]));
  root.innerHTML = `<h2>CRM leads</h2>
    <form class="portal-form data-card" data-filters>
      <div class="portal-filter-grid">
        <label>Search<input name="q" type="search" maxlength="120" value="${escapeHtml(filters.q)}" placeholder="Name, email, or phone"></label>
        <label>Stage<select name="stage"><option value="">All stages</option>${textOptions(Object.keys(leadTransitions), filters.stage)}</select></label>
        <label>Owner<select name="assignedTo"><option value="">All owners</option>${optionList(owners, ({ id }) => id, ({ email }) => email, filters.assignedTo)}</select></label>
        <label>Follow-up<select name="due"><option value="">Any</option>
          ${optionList([["scheduled", "Scheduled or overdue"], ["overdue", "Overdue"]], ([value]) => value, ([, label]) => label, filters.due)}</select></label>
      </div>
      <button class="button button-small" type="submit">Apply filters</button>
    </form>
    <div data-admin-error class="inline-result" role="status"></div>
    <div data-list>${table(["Lead", "Email", "Stage", "Owner", "Next follow-up"], data.map((lead) => `<tr>
      <td><button class="button button-secondary button-small" type="button" data-lead="${escapeHtml(lead.id)}">${escapeHtml(lead.name)}</button></td>
      <td>${escapeHtml(lead.email)}</td><td>${chip(lead.stage)}</td><td>${escapeHtml(ownerById.get(lead.assignedTo) || "Unassigned")}</td>
      <td>${formatDate(lead.nextFollowUp)}</td></tr>`))}</div>
    <div data-detail></div>`;
  const redraw = () => crmView(root).catch((error) => showAdminError(root, error));
  gridPages($("[data-list]", root), state, pagination, redraw);
  $("[data-filters]", root).addEventListener("submit", (event) => {
    event.preventDefault();
    Object.assign(state, { filters: filterValue(event.currentTarget), page: 1, lead: undefined });
    redraw();
  });
  const detail = $("[data-detail]", root);
  const open = (id, focus = false) => {
    const frame = document.createElement("div");
    detail.replaceChildren(frame);
    state.lead = id;
    crmLeadDetail(id, owners, frame).then(() => {
      if (focus) $("h3", frame)?.focus();
    }).catch((error) => { frame.textContent = error.message; });
  };
  root.querySelectorAll("[data-lead]").forEach((button) => button.addEventListener("click", () => open(button.dataset.lead, true)));
  if (state.lead) open(state.lead);
}

async function crmLeadDetail(id, owners, root) {
  const path = `/api/admin/leads/${id}`;
  const { data: { lead, quote, client, stages, followUps, communications } } = await request(path);
  const nextStages = leadTransitions[lead.stage] ?? [];
  root.innerHTML = `<section class="data-card dispatch-detail">
    <h3 tabindex="-1">${escapeHtml(lead.name)} · ${chip(lead.stage)}</h3>
    <p>${escapeHtml(lead.email)}${lead.phone ? ` · ${escapeHtml(lead.phone)}` : ""}</p>
    ${quote ? `<p>Quote ${escapeHtml(quote.reference)} · ${money(quote.total, quote.currency)} · ${escapeHtml(quote.status)}</p>` : ""}
    ${client ? `<p>Client account: ${escapeHtml(client.name)}</p>` : ""}
    <div class="portal-filter-grid">
      <form class="portal-form" data-owner>
        <h4>Lead owner</h4>
        <label>Assigned administrator<select name="assignedTo"><option value="">Unassigned</option>${optionList(owners, ({ id }) => id, ({ email }) => email, lead.assignedTo)}</select></label>
        <button class="button" type="submit">Save owner</button><div role="status" class="inline-result"></div>
      </form>
      ${nextStages.length ? `<form class="portal-form" data-stage>
        <h4>Lead stage</h4><label>Next stage<select name="stage">${textOptions(nextStages)}</select></label>
        <button class="button" type="submit">Advance stage</button><div role="status" class="inline-result"></div>
      </form>` : ""}
    </div>
    <h4>Follow-up tasks</h4><div role="status" class="inline-result" data-follow-status></div>
    ${table(["Task", "Due", "Status", "Actions"], followUps.map((task) => `<tr><td>${escapeHtml(task.description)}</td><td>${formatDate(task.dueAt)}</td>
      <td>${chip(task.status)}</td><td>${task.status === "Pending" ? `<button type="button" class="button button-small" data-task="${escapeHtml(task.id)}" data-next="Completed">Complete</button>
      <button type="button" class="button button-small button-secondary" data-task="${escapeHtml(task.id)}" data-next="Cancelled">Cancel task</button>` : "—"}</td></tr>`))}
    <form class="portal-form" data-follow-up>
      <div class="portal-filter-grid"><label>Follow-up task<input name="description" minlength="3" maxlength="500" required></label>
        <label>Due date and time<input type="datetime-local" name="dueAt" required></label></div>
      <button class="button" type="submit">Add follow-up</button><div role="status" class="inline-result"></div>
    </form>
    <h4>Stage history</h4>
    ${table(["From", "To", "When"], stages.map((item) => `<tr><td>${escapeHtml(item.fromStage || "—")}</td><td>${chip(item.toStage)}</td><td>${formatDate(item.createdAt)}</td></tr>`))}
    <h4>Communications</h4>
    ${table(["Channel", "Direction", "Subject", "Status", "When"], communications.map((item) => `<tr>
      <td>${escapeHtml(item.channel)}</td><td>${escapeHtml(item.direction)}</td>
      <td>${escapeHtml(item.subject)}${item.bodySummary ? `<details><summary>Note</summary><p class="contract-copy">${escapeHtml(item.bodySummary)}</p></details>` : ""}</td>
      <td>${chip(item.deliveryStatus)}</td><td>${formatDate(item.createdAt)}</td></tr>`))}
    <form class="portal-form" data-communication>
      <h4>Log a communication</h4>
      <div class="portal-filter-grid"><label>Channel<select name="channel">${textOptions(["Phone", "Email", "SMS", "In Person"])}</select></label>
        <label>Direction<select name="direction">${textOptions(["Outbound", "Inbound"])}</select></label></div>
      <label>Subject<input name="subject" minlength="3" maxlength="300" required></label>
      <label>Note<textarea name="bodySummary" maxlength="1000"></textarea></label>
      <button class="button" type="submit">Save communication record</button><div role="status" class="inline-result"></div>
    </form>
  </section>`;
  const save = async (suffix, values) => {
    await request(`${path}/${suffix}`, jsonRequest(values));
    await crmLeadDetail(id, owners, root);
  };
  bindOperationForm(root, "[data-owner]", (form) => save("assignment", { assignedTo: form.get("assignedTo") || null }));
  bindOperationForm(root, "[data-stage]", (form) => save("stage", { stage: form.get("stage") }));
  bindOperationForm(root, "[data-follow-up]", (form) => save("follow-ups", {
    description: form.get("description"), dueAt: new Date(form.get("dueAt")).toISOString()
  }));
  bindOperationForm(root, "[data-communication]", (form) => save("communications", Object.fromEntries(form)));
  root.querySelectorAll("[data-task]").forEach((button) => button.addEventListener("click", () => {
    portalAction($("[data-follow-status]", root), () => save(`follow-ups/${button.dataset.task}/decision`, { status: button.dataset.next }));
  }));
}

async function billingView(root) {
  const state = adminViews.invoices;
  const filters = state.filters ?? {};
  const query = new URLSearchParams({ ...filters, page: String(state.page ?? 1) });
  if (filters.from) query.set("from", endOfDeviceDay(filters.from));
  if (filters.to) query.set("to", endOfDeviceDay(filters.to, true));
  const [{ data: invoices, pagination }, { data: { clients } }] = await Promise.all([
    request(`/api/admin/invoices?${query}`), request("/api/admin/dispatch/options")
  ]);
  root.innerHTML = `<h2>Billing</h2>
    <form class="portal-form data-card" data-filters>
      <div class="portal-filter-grid">
        <label>Search<input name="q" type="search" maxlength="100" value="${escapeHtml(filters.q)}" placeholder="Invoice number or customer"></label>
        <label>From<input type="date" name="from" value="${escapeHtml(filters.from)}"></label>
        <label>Through<input type="date" name="to" value="${escapeHtml(filters.to)}"></label>
        <label>Status<select name="status"><option value="">All active invoices</option>${textOptions(["Unpaid", "Partially Paid", "Paid", "Overdue", "Void"], filters.status)}</select></label>
      </div><button class="button button-small" type="submit">Apply filters</button>
    </form>
    <div data-admin-error class="inline-result" role="status"></div>
    <div data-list>${table(["Invoice", "Client", "Due", "Total", "Balance", "Status"], invoices.map((invoice) => `<tr>
      <td><button class="button button-secondary button-small" type="button" data-bill="${escapeHtml(invoice.id)}">${escapeHtml(invoice.invoiceNumber)}</button></td>
      <td>${escapeHtml(invoice.clientName)}</td><td>${formatDate(invoice.dueAt, false)}</td><td>${money(invoice.total, invoice.currency)}</td>
      <td>${money(invoice.balance.balance, invoice.currency)}</td><td>${chip(invoice.status === "Void" ? "Void" : invoice.balance.overdue ? `${invoice.balance.status} · Overdue` : invoice.balance.status)}</td>
    </tr>`))}</div>
    <div data-detail></div>
    <section class="data-card">
      <h3>Customer statement</h3>
      <form class="portal-form" data-statement>
        <div class="portal-filter-grid">
          <label>Customer<select name="clientId" required><option value="">Select customer</option>${optionList(clients, ({ id }) => id, ({ name }) => name)}</select></label>
          <label>From<input type="date" name="from" required></label><label>Through<input type="date" name="to" required></label>
        </div><button class="button" type="submit">View statement</button><div role="status" class="inline-result"></div>
      </form><div data-statement-result></div>
    </section>
    <details class="data-card">
      <summary>Issue a new invoice</summary>
      <form class="portal-form" data-invoice-create>
        <div class="portal-filter-grid">
          <label>Customer<select name="clientId" required><option value="">Select customer</option>${optionList(clients, ({ id }) => id, ({ name }) => name)}</select></label>
          <label>Invoice date<input type="date" name="issuedAt" required></label>
          <label>Due date<input type="date" name="dueAt" required></label>
          <label>Tax rate (%)<input type="number" name="taxRate" value="0" min="0" max="100" step=".001" required></label>
        </div>
        <div data-invoice-items></div>
        <div><button class="button button-secondary button-small" type="button" data-add-line>Add line</button></div>
        <button class="button" type="submit">Issue invoice</button><div role="status" class="inline-result"></div>
      </form>
    </details>`;
  const redraw = () => billingView(root).catch((error) => showAdminError(root, error));
  gridPages($("[data-list]", root), state, pagination, redraw);
  $("[data-filters]", root).addEventListener("submit", (event) => {
    event.preventDefault();
    const fields = filterValue(event.currentTarget);
    if (fields.from && fields.to && fields.from > fields.to) { showAdminError(root, new Error("The end date must be on or after the start date.")); return; }
    Object.assign(state, { filters: fields, page: 1, invoice: undefined });
    redraw();
  });
  const open = (id, focus = false) => {
    const frame = document.createElement("div");
    $("[data-detail]", root).replaceChildren(frame);
    state.invoice = id;
    invoiceDetail(id, frame).then(() => {
      if (focus) $("h3", frame)?.focus();
    }).catch((error) => { frame.textContent = error.message; });
  };
  root.querySelectorAll("[data-bill]").forEach((button) => button.addEventListener("click", () => open(button.dataset.bill, true)));
  if (state.invoice) open(state.invoice);
  bindOperationForm(root, "[data-statement]", async (form) => {
    const slug = `/api/admin/statements/${form.get("clientId")}`;
    const from = form.get("from");
    const to = form.get("to");
    if (from > to) throw new Error("The end date must be on or after the start date.");
    const query = new URLSearchParams({ from: endOfDeviceDay(from), to: endOfDeviceDay(to, true) });
    const { data } = await request(`${slug}?${query}`);
    const target = $("[data-statement-result]", root);
    const events = [
      ...data.invoices.map((item) => [item.issuedAt, `Invoice ${item.invoiceNumber}`, item.total]),
      ...data.payments.map((item) => [item.paidAt, item.status === "Reversal" ? "Manual payment reversal" : `Manual payment: ${item.method}`, -Number(item.amount)]),
      ...data.credits.map((item) => [item.createdAt, "Credit", -Number(item.amount)])
    ].sort(([a], [b]) => new Date(a) - new Date(b));
    target.innerHTML = `<p>Opening balance: ${money(data.openingBalance)}</p>
      ${table(["Date", "Entry", "Amount"], events.map(([date, label, amount]) => `<tr><td>${formatDate(date, false)}</td><td>${escapeHtml(label)}</td><td>${money(amount)}</td></tr>`))}
      <p><strong>Closing balance: ${money(data.closingBalance)}</strong></p>
      <button type="button" class="button button-small button-secondary">Download statement PDF</button>`;
    $("button", target).addEventListener("click", () => portalAction($("[data-statement] [role=status]", root),
      () => downloadPortalPdf(`${slug}?${query}&format=pdf`, "billing-statement.pdf")));
    return "Statement generated.";
  });
  const itemRoot = $("[data-invoice-items]", root);
  const addLine = () => {
    if (itemRoot.children.length >= 50) return;
    const line = document.createElement("div");
    line.className = "portal-filter-grid invoice-line";
    line.innerHTML = `<label>Description<input name="description" maxlength="300" required></label>
      <label>Quantity<input name="quantity" type="number" value="1" min=".01" max="10000" step=".01" required></label>
      <label>Unit price<input name="unitPrice" type="number" min="0" max="100000" step=".01" required></label>
      <button type="button" class="button button-secondary button-small">Remove line</button>`;
    $("button", line).addEventListener("click", () => { if (itemRoot.children.length > 1) line.remove(); });
    itemRoot.append(line);
  };
  addLine();
  $("[data-add-line]", root).addEventListener("click", addLine);
  bindOperationForm(root, "[data-invoice-create]", async (form) => {
    const issuedAt = form.get("issuedAt");
    const dueAt = form.get("dueAt");
    if (issuedAt > dueAt) throw new Error("The due date must be on or after the invoice date.");
    const quantity = form.getAll("quantity");
    const unitPrice = form.getAll("unitPrice");
    const items = form.getAll("description").map((description, index) => ({ description, quantity: Number(quantity[index]), unitPrice: Number(unitPrice[index]) }));
    const { data } = await request("/api/admin/invoices", jsonRequest({
      clientId: form.get("clientId"), issuedAt: endOfDeviceDay(issuedAt), dueAt: endOfDeviceDay(dueAt, true),
      taxRate: Number(form.get("taxRate")), items
    }));
    state.invoice = data.id;
    await billingView(root);
  });
}

async function invoiceDetail(id, root) {
  const { data: { invoice, client, items, balance, payments } } = await request(`/api/admin/invoices/${id}`);
  const moneyIn = (value) => money(value, invoice.currency);
  root.innerHTML = `<section class="data-card dispatch-detail">
    <h3 tabindex="-1">${escapeHtml(invoice.invoiceNumber)} · ${escapeHtml(client.name)}</h3>
    <p>Issued ${formatDate(invoice.issuedAt, false)} · Due ${formatDate(invoice.dueAt, false)} · Balance ${moneyIn(balance.balance)}</p>
    ${table(["Line item", "Quantity", "Unit", "Amount"], items.map((item) => `<tr><td>${escapeHtml(item.description)}</td>
      <td>${escapeHtml(item.quantity)}</td><td>${moneyIn(item.unitPrice)}</td><td>${moneyIn(item.amount)}</td></tr>`))}
    <p>Subtotal ${moneyIn(invoice.subtotal)} · Tax ${moneyIn(invoice.tax)} · Total ${moneyIn(invoice.total)}</p>
    <button type="button" class="button button-small button-secondary" data-invoice-pdf>Download invoice PDF</button>
    <div class="inline-result" role="status" data-download-message></div>
    <h4>Manual payments</h4>
    ${table(["Date", "Method", "Reference", "Applied", "Entry", "Recorded by"], payments.map((payment) => `<tr>
      <td>${formatDate(payment.paidAt, false)}</td><td>${escapeHtml(payment.method)}</td><td>${escapeHtml(payment.reference || "—")}</td>
      <td>${moneyIn(payment.allocatedAmount)}</td><td>${escapeHtml(payment.status === "Recorded" ? "Manual payment recorded" : payment.status)}</td>
      <td>${escapeHtml(payment.recordedByEmail || "Administrator")}</td></tr>`))}
    <div class="portal-filter-grid">
      ${balance.balance > 0 && invoice.status !== "Void" ? `<form class="portal-form" data-manual-payment>
        <h4>Record an offline payment</h4>
        <label>Amount<input type="number" name="amount" min=".01" max="${escapeHtml(balance.balance)}" step=".01" required></label>
        <label>Payment date<input type="date" name="paidAt" required></label>
        <label>Method<select name="method">${textOptions(["Cash", "Check", "Bank transfer", "Card terminal", "Other"])}</select></label>
        <label>Reference<input name="reference" maxlength="120"></label>
        <button class="button" type="submit">Record payment</button><div role="status" class="inline-result"></div>
      </form>` : ""}
      ${payments.some(({ status }) => status === "Recorded") ? `<form class="portal-form" data-reversal>
        <h4>Reverse an offline payment</h4>
        <label>Payment<select name="paymentId" required><option value="">Select payment</option>${optionList(payments.filter(({ status }) => status === "Recorded"), ({ id }) => id, (payment) => `${formatDate(payment.paidAt, false)} · ${moneyIn(payment.amount)} · ${payment.method}`)}</select></label>
        <label>Reason<textarea name="reason" minlength="3" maxlength="500" required></textarea></label>
        <button class="button" type="submit">Record reversal</button><div role="status" class="inline-result"></div>
      </form>` : ""}
    </div>
  </section>`;
  $("[data-invoice-pdf]", root).addEventListener("click", () => portalAction($("[data-download-message]", root), async () => {
    await downloadPortalPdf(`/api/admin/invoices/${id}/pdf`, "invoice.pdf");
    return "Download started.";
  }));
  const paymentKey = crypto.randomUUID();
  bindOperationForm(root, "[data-manual-payment]", async (form) => {
    await request("/api/admin/payments", jsonRequest({
      clientId: invoice.clientId, invoiceId: id, amount: Number(form.get("amount")), paidAt: endOfDeviceDay(form.get("paidAt")),
      method: form.get("method"), reference: form.get("reference").trim() || undefined, idempotencyKey: paymentKey
    }));
    await invoiceDetail(id, root);
  });
  const reversalKey = crypto.randomUUID();
  bindOperationForm(root, "[data-reversal]", async (form) => {
    await request(`/api/admin/payments/${form.get("paymentId")}/reversal`, jsonRequest({ idempotencyKey: reversalKey, reason: form.get("reason") }));
    await invoiceDetail(id, root);
  });
}

async function notificationOperationsView(root) {
  const state = adminViews.notifications;
  const filters = state.filters;
  const query = new URLSearchParams({ ...filters, page: String(state.page ?? 1) });
  const [{ data, pagination }, { data: settings }] = await Promise.all([
    request(`/api/admin/notifications?${query}`), request("/api/admin/notifications/settings")
  ]);
  root.innerHTML = `<h2>Notification Settings</h2>
    <section class="data-card"><h3>Administrator booking SMS</h3><p>${chip(settings.enabled ? "Enabled" : "Disabled")}
      · ${escapeHtml(settings.provider)} · ${settings.recipientCount} configured recipients</p>
      <p>Set recipients and provider credentials in the protected server environment. Provider acceptance appears as Accepted until a delivery status is available.</p></section>
    <form class="data-card portal-form" data-notification-filters>
      <div class="portal-filter-grid">
        <label>Status<select name="status"><option value="">All statuses</option>${textOptions(["Failed", "Retry", "Pending", "Processing", "Accepted", "Sent", "Delivered"], filters.status)}</select></label>
        <label>Channel<select name="channel"><option value="">All channels</option>${textOptions(["email", "sms", "storage"], filters.channel)}</select></label>
      </div>
      <label class="checkbox-label"><input type="checkbox" name="bookingAlerts" value="true" ${filters.bookingAlerts ? "checked" : ""}> Booking alerts only</label>
      ${filters.aggregateId ? '<p>Showing alerts for the selected booking. Apply filters to return to all bookings.</p>' : ""}
      <button type="submit" class="button button-small">Apply filters</button>
    </form>
    <section data-notifications>
      <div class="inline-result" data-notification-result role="status"></div>
      ${table(["Queued", "Event", "Channel", "Status", "Attempts", "Next attempt", "Last error", "Provider ID", "Action"], data.map((notice) => `<tr>
        <td>${formatDate(notice.createdAt)}</td><td>${escapeHtml(notice.eventType)}</td><td>${escapeHtml(notice.channel)}</td>
        <td>${chip(notice.status)}</td><td>${notice.attempts}</td>
        <td>${["Pending", "Retry"].includes(notice.status) ? formatDate(notice.nextAttemptAt) : "—"}</td>
        <td>${escapeHtml(notice.lastError || "—")}</td><td>${escapeHtml(notice.providerId || "—")}</td><td>${notificationAction(notice, settings.enabled)}</td></tr>`))}
    </section>`;
  const redraw = () => notificationOperationsView(root).catch((error) => showAdminError(root, error));
  gridPages($("[data-notifications]", root), state, pagination, redraw);
  $("[data-notification-filters]", root).addEventListener("submit", (event) => {
    event.preventDefault();
    Object.assign(state, { filters: filterValue(event.currentTarget), page: 1 });
    redraw();
  });
  root.querySelectorAll("[data-sms-action]").forEach((button) => button.addEventListener("click", () => {
    const providerChecked = button.closest("td").querySelector("input")?.checked ?? false;
    portalAction($("[data-notification-result]", root), async () => {
      await request(`/api/admin/notifications/${button.dataset.id}/${button.dataset.smsAction}`, jsonRequest({ providerChecked }));
      await notificationOperationsView(root);
      $("[data-notification-result]", root).textContent = button.dataset.smsAction === "retry" ? "SMS queued for retry." : "Provider status updated.";
    });
  }));
}

function notificationAction(notice, enabled) {
  if (notice.eventType !== "OnlineBookingCreated" || !enabled) return "—";
  const id = escapeHtml(notice.id);
  if (notice.status === "Failed" && notice.manualRetries < 3) {
    const check = notice.lastError?.includes("Check Twilio") ? '<label class="checkbox-label"><input type="checkbox"> I checked Twilio and found no prior send</label>' : "";
    return `${check}<button type="button" class="button button-small button-secondary" data-id="${id}" data-sms-action="retry">Queue retry</button>`;
  }
  if (notice.providerId && ["Accepted", "Sent"].includes(notice.status)) {
    return `<button type="button" class="button button-small button-secondary" data-id="${id}" data-sms-action="status">Check delivery</button>`;
  }
  return "—";
}

async function serviceSettingsView(root) {
  const [{ data: coverage }, { data: rateVersions }] = await Promise.all([
    request("/api/admin/service-areas"), request("/api/admin/pricing")
  ]);
  const postalRows = new Map();
  for (const area of coverage) {
    if (!postalRows.has(area.postalCode)) postalRows.set(area.postalCode, area);
  }
  const latest = new Map();
  for (const rule of rateVersions) {
    if (!latest.has(rule.code)) latest.set(rule.code, rule);
  }
  root.innerHTML = `<h2>Service settings</h2>
    <section class="data-card"><h3>Service coverage</h3>
      ${table(["Postal code", "Community", "Status", "Travel fee"], [...postalRows.values()].map((area) => `<tr><td>${escapeHtml(area.postalCode)}</td><td>${escapeHtml(area.community)}</td><td>${chip(area.status)}</td><td>${money(area.travelFee)}</td></tr>`))}
      <form class="portal-form" data-area>
        <div class="portal-filter-grid">
          <label>Postal code<input name="postalCode" minlength="3" maxlength="20" required></label>
          <label>Community<input name="community" minlength="2" maxlength="160" required></label>
          <label>State or region<input name="region" maxlength="160"></label>
          <label>Availability<select name="status">${textOptions(["Available", "Waitlist", "Unavailable"])}</select></label>
          <label>Travel fee<input name="travelFee" type="number" min="0" step=".01" value="0" required></label>
        </div><p class="portal-help">Saving a postal code applies its new coverage immediately. Any travel fee requires an assisted quote.</p>
        <button type="submit" class="button">Save coverage</button><div class="inline-result" role="status"></div>
      </form>
    </section>
    <section class="data-card"><h3>Pricing rules</h3>
      ${table(["Rate", "Type", "Value", "Version", "Starts"], [...latest.values()].map((item) => `<tr><td>${escapeHtml(item.label)}</td>
        <td>${escapeHtml(item.ruleType)}</td><td>${escapeHtml(item.amount)}</td><td>${item.version}</td><td>${formatDate(item.effectiveFrom)}</td></tr>`))}
      <form class="portal-form" data-pricing-rule>
        <div class="portal-filter-grid"><label>Rate<select name="code" required><option value="">Select rate</option>
          ${optionList([...latest.values()], ({ code }) => code, ({ label }) => label)}</select></label>
          <label>New value<input type="number" name="amount" min="0" max="100000" step=".0001" required></label>
          <label>Starts at<input type="datetime-local" name="effectiveFrom"></label>
        </div><p class="portal-help">Leave the start time empty to apply the rate immediately. Previously saved quote versions are preserved.</p>
        <button class="button" type="submit">Create rate version</button><div role="status" class="inline-result"></div>
      </form>
    </section>
    <section class="data-card"><h3>Customer testimonial</h3>
      <form class="portal-form" data-testimonial>
        <label>Approved display name<input name="displayName" minlength="2" maxlength="120" required></label>
        <label>Approved quote<textarea name="quote" minlength="10" maxlength="1000" required></textarea></label>
        <label class="checkbox-label"><input name="permission" type="checkbox" required> The customer gave permission to publish this wording and display name.</label>
        <button class="button" type="submit">Publish testimonial</button><div role="status" class="inline-result"></div>
      </form>
    </section>`;
  bindOperationForm(root, "[data-area]", async (form) => {
    await request("/api/admin/service-areas", jsonRequest({
      postalCode: form.get("postalCode"), community: form.get("community"), region: form.get("region").trim() || undefined,
      status: form.get("status"), travelFee: Number(form.get("travelFee"))
    }));
    await serviceSettingsView(root);
  });
  bindOperationForm(root, "[data-pricing-rule]", async (form) => {
    const effectiveFrom = form.get("effectiveFrom");
    await request(`/api/admin/pricing/${encodeURIComponent(form.get("code"))}/versions`, jsonRequest({
      amount: Number(form.get("amount")), effectiveFrom: effectiveFrom ? new Date(effectiveFrom).toISOString() : undefined
    }));
    await serviceSettingsView(root);
  });
  bindOperationForm(root, "[data-testimonial]", async (form) => {
    await request("/api/admin/testimonials", jsonRequest({
      displayName: form.get("displayName"), quote: form.get("quote"), publicationPermission: form.has("permission")
    }));
    $("[data-testimonial]", root).reset();
    return "Testimonial published.";
  });
}

const staffDocumentLabels = {
  IDENTITY: "Identity verification", BACKGROUND: "Background-check authorization",
  TAX_FORMS: "Tax form", AGREEMENT: "Signed staff agreement"
};

async function staffOperationsView(root) {
  const [{ data: staff }, { data: applications }, { data: resources }, { data: templates }] = await Promise.all([
    request("/api/admin/staff"), request("/api/admin/staff/applications"),
    request("/api/admin/staff/onboarding-resources"), request("/api/admin/contracts/templates?scope=Staff&pageSize=100")
  ]);
  root.innerHTML = `<h2>Staff</h2>
    ${table(["Employee", "Email", "Approval", "Onboarding"], staff.map((employee) => `<tr>
      <td><button type="button" class="button button-small button-secondary" data-staff="${escapeHtml(employee.id)}">${escapeHtml(employee.employeeNumber)}</button></td>
      <td>${escapeHtml(employee.email)}</td><td>${chip(employee.approvalStatus)}</td><td>${employee.onboardingPercent}%</td></tr>`))}
    <div data-staff-detail></div>
    <h3>Applications</h3><div class="inline-result" data-application-status role="status"></div>
    ${table(["Applicant", "Email", "Submitted", "Status", "Review"], applications.map((item) => `<tr>
      <td>${escapeHtml(item.name)}${item.experience ? `<details><summary>Experience</summary><p class="contract-copy">${escapeHtml(item.experience)}</p></details>` : ""}</td>
      <td>${escapeHtml(item.email)}${item.phone ? `<br>${escapeHtml(item.phone)}` : ""}</td>
      <td>${formatDate(item.submittedAt)}</td><td>${chip(item.status)}</td><td>${item.status === "Submitted" ?
        `<button class="button button-small" type="button" data-application="${escapeHtml(item.id)}" data-status="Onboarding">Start onboarding</button>
        <button class="button button-small button-secondary" type="button" data-application="${escapeHtml(item.id)}" data-status="Rejected">Reject application</button>` : "—"}</td></tr>`))}
    <section class="data-card"><h3>Onboarding resources</h3>
      ${resources.map((task) => `<form class="portal-form" data-training="${escapeHtml(task.code)}">
        <h4>${escapeHtml(task.label)}</h4>
        <label>Training link<input type="url" name="resourceUrl" maxlength="1000" value="${escapeHtml(task.resourceUrl)}"></label>
        <label>Instructions<textarea name="description" maxlength="1000">${escapeHtml(task.description)}</textarea></label>
        <button type="submit" class="button">Save training resource</button><div class="inline-result" role="status"></div>
      </form>`).join("")}
    </section>
    <section class="data-card"><h3>Staff agreement templates</h3>
      ${table(["Name", "Version"], templates.map(({ name, version }) => `<tr><td>${escapeHtml(name)}</td><td>${version}</td></tr>`))}
      <form class="portal-form" data-staff-template>
        <label>Name<input name="name" minlength="2" maxlength="200" required></label>
        <label>Approved agreement text<textarea name="body" minlength="20" maxlength="35000" rows="6" required></textarea></label>
        <p class="portal-help">Use {{staffName}} for the staff member’s name. Reuse a name to create a new version.</p>
        <button type="submit" class="button">Save staff template version</button><div class="inline-result" role="status"></div>
      </form>
    </section>`;
  root.querySelectorAll("[data-staff]").forEach((button) => button.addEventListener("click", () => {
    const frame = document.createElement("div");
    $("[data-staff-detail]", root).replaceChildren(frame);
    const employee = staff.find(({ id }) => id === button.dataset.staff);
    staffReviewDetail(employee, frame).then(() => $("h3", frame)?.focus()).catch((error) => { frame.textContent = error.message; });
  }));
  root.querySelectorAll("[data-application]").forEach((button) => button.addEventListener("click", () => {
    portalAction($("[data-application-status]", root), async () => {
      await request(`/api/admin/staff/applications/${button.dataset.application}/review`, jsonRequest({ status: button.dataset.status }));
      await staffOperationsView(root);
    });
  }));
  for (const resource of resources) {
    bindOperationForm(root, `[data-training="${resource.code}"]`, async (form) => {
      await request(`/api/admin/staff/onboarding-resources/${resource.code}`, { ...jsonRequest({
        resourceUrl: form.get("resourceUrl").trim() || null, description: form.get("description").trim() || null
      }), method: "PATCH" });
      return "Training resource saved.";
    });
  }
  bindOperationForm(root, "[data-staff-template]", async (form) => {
    await request("/api/admin/contracts/templates", jsonRequest({ ...Object.fromEntries(form), scope: "Staff" }));
    await staffOperationsView(root);
  });
}

async function staffReviewDetail(employee, root) {
  const path = `/api/admin/staff/${employee.id}`;
  const [{ data: documents }, { data: windows }, { data: agreements }, { data: templates }] = await Promise.all([
    request(`${path}/documents`), request(`${path}/availability`),
    request(`${path}/agreements`), request("/api/admin/contracts/templates?scope=Staff&pageSize=100")
  ]);
  root.innerHTML = `<section class="data-card dispatch-detail">
    <h3 tabindex="-1">${escapeHtml(employee.employeeNumber)} · ${escapeHtml(employee.email)}</h3>
    <p>${chip(employee.approvalStatus)} · ${employee.onboardingPercent}% complete</p>
    <form class="portal-form" data-approval>
      <label>Approval decision<select name="status" required><option value="">Select a decision</option>
        ${employee.onboardingPercent === 100 ? "<option>Approved</option>" : ""}<option>Rejected</option><option>Suspended</option></select></label>
      <button class="button" type="submit">Save approval status</button><div role="status" class="inline-result"></div>
    </form>
    <h4>Staff documents</h4><div class="inline-result" role="status" data-download-doc-message></div>
    ${table(["Document", "Received", "Status", "Download"], documents.map((item) => `<tr>
      <td>${escapeHtml(staffDocumentLabels[item.documentType] || item.documentType)}</td><td>${formatDate(item.createdAt)}</td><td>${chip(item.status)}</td>
      <td><button class="button button-secondary button-small" type="button" data-staff-document="${escapeHtml(item.id)}">Download privately</button></td></tr>`))}
    ${documents.filter(({ status }) => status === "PendingReview").map((item) => `<form class="portal-form" data-review-staff-doc="${escapeHtml(item.id)}">
      <h4>Review ${escapeHtml(staffDocumentLabels[item.documentType] || item.documentType)}</h4>
      <label>Decision<select name="status"><option>Approved</option><option>Rejected</option></select></label>
      <label>Notes for the applicant<textarea name="reviewNotes" maxlength="500" placeholder="Required for rejection. Avoid private identifiers."></textarea></label>
      <button type="submit" class="button">Save document decision</button><div role="status" class="inline-result"></div>
    </form>`).join("")}
    <h4>Staff agreements</h4><div role="status" class="inline-result" data-agreement-message></div>
    ${table(["Agreement", "Version", "Status", "Document"], agreements.map((item) => `<tr><td>${escapeHtml(item.reference)}</td>
      <td>${item.templateVersion}</td><td>${chip(item.status)}</td><td>${item.status === "Signed" ?
        `<button type="button" class="button button-secondary button-small" data-download-staff-agreement="${escapeHtml(item.id)}">Download</button>` : "—"}</td></tr>`))}
    ${["Pending", "Approved"].includes(employee.approvalStatus) ? `<form class="portal-form" data-issue-staff-agreement>
      <label>Agreement template<select name="templateId" required><option value="">Choose template</option>
        ${optionList(templates.filter(({ isActive }) => isActive), ({ id }) => id, ({ name, version }) => `${name} · v${version}`)}</select></label>
      <button type="submit" class="button">Send for signature</button><div role="status" class="inline-result"></div>
    </form>` : ""}
    <h4>Availability</h4>
    ${table(["Start", "End"], windows.map((window) => `<tr><td>${formatDate(window.startsAt)}</td><td>${formatDate(window.endsAt)}</td></tr>`))}
    ${employee.approvalStatus === "Approved" ? `<form class="portal-form" data-availability>
      <div class="portal-filter-grid"><label>Start<input type="datetime-local" name="startsAt" required></label>
        <label>End<input type="datetime-local" name="endsAt" required></label></div>
      <button class="button" type="submit">Add availability</button><div role="status" class="inline-result"></div>
    </form>` : ""}
  </section>`;
  bindOperationForm(root, "[data-approval]", async (form) => {
    const { data } = await request(`${path}/approval`, jsonRequest({ status: form.get("status") }));
    await staffReviewDetail({ ...employee, ...data }, root);
  });
  bindOperationForm(root, "[data-availability]", async (form) => {
    await request(`${path}/availability`, jsonRequest({
      startsAt: new Date(form.get("startsAt")).toISOString(), endsAt: new Date(form.get("endsAt")).toISOString()
    }));
    await staffReviewDetail(employee, root);
  });
  bindOperationForm(root, "[data-issue-staff-agreement]", async (form) => {
    await request(`${path}/agreements`, jsonRequest({ templateId: form.get("templateId") }));
    await staffReviewDetail(employee, root);
  });
  root.querySelectorAll("[data-download-staff-agreement]").forEach((button) => button.addEventListener("click", () => {
    portalAction($("[data-agreement-message]", root), async () => {
      const { data } = await request(`${path}/agreements/${button.dataset.downloadStaffAgreement}/document`);
      location.assign(data.url);
      return "Download started.";
    });
  }));
  root.querySelectorAll("[data-review-staff-doc]").forEach((element) => {
    element.addEventListener("submit", (event) => {
      event.preventDefault();
      const form = new FormData(element);
      portalAction($("[role=status]", element), async () => {
        await request(`${path}/documents/${element.dataset.reviewStaffDoc}/review`, jsonRequest({
          status: form.get("status"), reviewNotes: form.get("reviewNotes").trim() || undefined
        }));
        const { data } = await request("/api/admin/staff");
        await staffReviewDetail(data.find(({ id }) => id === employee.id) ?? employee, root);
      });
    });
  });
  root.querySelectorAll("[data-staff-document]").forEach((button) => button.addEventListener("click", () => {
    portalAction($("[data-download-doc-message]", root), async () => {
      const { data } = await request(`${path}/documents/${button.dataset.staffDocument}/download`);
      location.assign(data.url);
      return "Download started.";
    });
  }));
}

async function ownStaffAgreementsView(root) {
  const path = "/api/cleaner/onboarding/agreements";
  const { data } = await request(path);
  root.innerHTML = `<section class="data-card"><h3>Staff agreements</h3>
    <div role="status" class="inline-result" data-agreement-message></div>
    ${table(["Agreement", "Version", "Status", "Action"], data.map((item) => `<tr>
      <td>${escapeHtml(item.reference)}</td><td>${item.templateVersion}</td><td>${chip(item.status)}</td>
      <td>${item.status === "Sent" ? `<button type="button" class="button button-small" data-sign-staff="${escapeHtml(item.id)}">Read and sign</button>`
        : item.status === "Signed" ? `<button type="button" class="button button-small button-secondary" data-download-staff="${escapeHtml(item.id)}">Download</button>` : "—"}</td></tr>`))}
    <div data-staff-signature></div></section>`;
  root.querySelectorAll("[data-sign-staff]").forEach((button) => button.addEventListener("click", () => {
    const contract = data.find(({ id }) => id === button.dataset.signStaff);
    showSignatureForm(contract, $("[data-staff-signature]", root), async (input) => {
      await request(`${path}/${contract.id}/sign`, jsonRequest(input));
      await loadView("onboarding");
    });
  }));
  root.querySelectorAll("[data-download-staff]").forEach((button) => button.addEventListener("click", () => {
    portalAction($("[data-agreement-message]", root), async () => {
      const { data } = await request(`${path}/${button.dataset.downloadStaff}/document`);
      location.assign(data.url);
      return "Download started.";
    });
  }));
}

async function signedUpload(url, file) {
  const body = new FormData();
  body.append("cacheControl", "0");
  body.append("", file);
  const response = await fetch(url, { method: "PUT", body, headers: { "x-upsert": "false" } });
  if (!response.ok && response.status !== 409) throw new Error("The private upload was interrupted or rejected.");
}

async function staffDocumentsView(root) {
  const path = "/api/cleaner/onboarding/documents";
  const { data } = await request(path);
  root.innerHTML = `<section class="data-card">
    <h3>Private onboarding documents</h3>
    <p class="portal-help">Upload only the requested document. Authorized staff can review submitted files in the portal.</p>
    ${table(["Document", "Submitted", "Status", "Reviewer note"], data.map((item) => `<tr>
      <td>${escapeHtml(staffDocumentLabels[item.documentType] || item.documentType)}</td><td>${formatDate(item.createdAt)}</td>
      <td>${chip(item.status)}</td><td>${escapeHtml(item.reviewNotes || "—")}</td></tr>`))}
    <form class="portal-form" data-staff-upload>
      <label>Document type<select name="documentType">${optionList(Object.entries(staffDocumentLabels), ([value]) => value, ([, label]) => label)}</select></label>
      <label>File<input name="file" type="file" accept="application/pdf,image/jpeg,image/png" required></label>
      <button type="submit" class="button">Submit for review</button><div class="inline-result" role="status"></div>
    </form>
  </section>`;
  let uploadId = crypto.randomUUID();
  $("[data-staff-upload]", root).addEventListener("change", () => { uploadId = crypto.randomUUID(); });
  bindOperationForm(root, "[data-staff-upload]", async (form) => {
    const file = form.get("file");
    const { data } = await request(`${path}/upload`, jsonRequest({
      uploadId, documentType: form.get("documentType"), mimeType: file.type, sizeBytes: file.size
    }));
    if (data.signedUrl) await signedUpload(data.signedUrl, file);
    await request(`${path}/${data.id}/complete`, { method: "POST" });
    await staffDocumentsView(root);
    $("[data-staff-upload] [role=status]", root).textContent = "Document submitted for review.";
  });
}

async function agreementOperationsView(root) {
  const path = "/api/admin/contracts";
  const [{ data: contracts }, { data: templates }, { data: { clients } }] = await Promise.all([
    request(`${path}?pageSize=100`), request(`${path}/templates?pageSize=100`), request("/api/admin/dispatch/options")
  ]);
  const clientName = new Map(clients.map(({ id, name }) => [id, name]));
  root.innerHTML = `<h2>Agreements</h2>
    ${table(["Agreement", "Client", "Version", "Status"], contracts.map((contract) => `<tr>
      <td><button type="button" class="button button-small button-secondary" data-contract="${escapeHtml(contract.id)}">${escapeHtml(contract.reference)}</button></td>
      <td>${escapeHtml(clientName.get(contract.clientId) || "Client record")}</td><td>${contract.templateVersion}</td><td>${chip(contract.status)}</td></tr>`))}
    <div data-agreement-detail></div>
    <section class="data-card">
      <h3>Draft an agreement</h3>
      <form class="portal-form" data-draft>
        <div class="portal-filter-grid">
          <label>Client<select name="clientId" required><option value="">Choose client</option>${optionList(clients, ({ id }) => id, ({ name }) => name)}</select></label>
          <label>Template version<select name="templateId" required><option value="">Choose template</option>${optionList(templates.filter(({ isActive }) => isActive), ({ id }) => id, ({ name, version }) => `${name} · v${version}`)}</select></label>
          <label>Starts on<input name="startsAt" type="date"></label>
          <label>Ends on<input name="endsAt" type="date"></label>
        </div><button type="submit" class="button">Create draft</button><div class="inline-result" role="status"></div>
      </form>
    </section>
    <section class="data-card">
      <h3>Agreement templates</h3>
      ${table(["Name", "Version", "Text"], templates.map((template) => `<tr><td>${escapeHtml(template.name)}</td><td>${template.version}</td>
        <td><details><summary>View text</summary><p class="contract-copy">${escapeHtml(template.body)}</p></details></td></tr>`))}
      <form class="portal-form" data-template>
        <label>Template name<input name="name" minlength="2" maxlength="200" required></label>
        <label>Approved agreement text<textarea name="body" minlength="20" maxlength="35000" rows="7" required></textarea></label>
        <p class="portal-help">Use the same template name to create a new version. Place {{clientName}} where the client’s name should appear.</p>
        <button type="submit" class="button">Create template version</button><div class="inline-result" role="status"></div>
      </form>
    </section>`;
  const open = (id) => {
    const frame = document.createElement("div");
    $("[data-agreement-detail]", root).replaceChildren(frame);
    agreementDetail(id, frame).then(() => $("h3", frame)?.focus()).catch((error) => { frame.textContent = error.message; });
  };
  root.querySelectorAll("[data-contract]").forEach((button) => button.addEventListener("click", () => open(button.dataset.contract)));
  bindOperationForm(root, "[data-template]", async (form) => {
    await request(`${path}/templates`, jsonRequest(Object.fromEntries(form)));
    await agreementOperationsView(root);
  });
  bindOperationForm(root, "[data-draft]", async (form) => {
    const startsAt = form.get("startsAt");
    const endsAt = form.get("endsAt");
    const { data } = await request(path, jsonRequest({
      clientId: form.get("clientId"), templateId: form.get("templateId"),
      startsAt: startsAt ? endOfDeviceDay(startsAt) : undefined,
      endsAt: endsAt ? endOfDeviceDay(endsAt, true) : undefined
    }));
    await agreementOperationsView(root);
    $("[data-agreement-detail]", root).textContent = `Draft ${data.reference} created.`;
  });
}

async function agreementDetail(id, root) {
  const path = `/api/admin/contracts/${id}`;
  const { data: { contract, client, properties, recurrences } } = await request(path);
  const transitions = { Draft: ["Sent"], Signed: ["Active"], Active: ["Expired", "Terminated"] };
  const statuses = transitions[contract.status] ?? [];
  root.innerHTML = `<section class="data-card">
    <h3 tabindex="-1">${escapeHtml(contract.reference)} · ${escapeHtml(client?.name)}</h3>
    <p>${chip(contract.status)} · Template version ${contract.templateVersion}</p>
    <details><summary>Read agreement</summary><p class="contract-copy">${escapeHtml(contract.renderedBody)}</p></details>
    ${contract.hasDocument ? '<p><button type="button" class="button button-small button-secondary" data-download-agreement>Download signed agreement</button></p><div role="status" class="inline-result" data-agreement-download></div>' : ""}
    ${statuses.length ? `<form class="portal-form" data-contract-status>
      <label>Next status<select name="status">${textOptions(statuses)}</select></label>
      <button type="submit" class="button">Save status</button><div role="status" class="inline-result"></div>
    </form>` : ""}
    <h4>Recurring visits</h4>
    ${table(["Property", "Cadence", "Next", "Duration", "Status"], recurrences.map((rule) => `<tr>
      <td>${escapeHtml(properties.find((property) => property.id === rule.propertyId)?.label || "Property")}</td>
      <td>${escapeHtml(rule.frequency)}</td><td>${formatDate(rule.nextRunAt)}</td><td>${rule.durationMinutes} min</td>
      <td>${chip(rule.isActive ? "Active" : "Inactive")}</td></tr>`))}
    ${contract.status === "Active" ? `<form class="portal-form" data-recurrence>
      <div class="portal-filter-grid">
        <label>Property<select name="propertyId" required><option value="">Pick property</option>${optionList(properties, ({ id }) => id, ({ label, address1 }) => `${label} · ${address1}`)}</select></label>
        <label>Cadence<select name="frequency">${textOptions(["Weekly", "Bi-weekly", "Monthly"])}</select></label>
        <label>First visit<input type="datetime-local" name="nextRunAt" required></label>
        <label>Minutes<input type="number" name="durationMinutes" min="30" max="720" value="120" required></label>
        <label>Last possible date<input type="date" name="endsAt"></label>
      </div><button type="submit" class="button">Schedule recurring visits</button><div role="status" class="inline-result"></div>
    </form>` : ""}
  </section>`;
  const download = $("[data-download-agreement]", root);
  download?.addEventListener("click", () => portalAction($("[data-agreement-download]", root), async () => {
    const { data } = await request(`${path}/document`);
    location.assign(data.url);
    return "Download started.";
  }));
  bindOperationForm(root, "[data-contract-status]", async (form) => {
    await request(`${path}/status`, jsonRequest({ status: form.get("status") }));
    await agreementDetail(id, root);
  });
  bindOperationForm(root, "[data-recurrence]", async (form) => {
    const endsAt = form.get("endsAt");
    await request(`${path}/recurrences`, jsonRequest({
      propertyId: form.get("propertyId"), frequency: form.get("frequency"),
      nextRunAt: new Date(form.get("nextRunAt")).toISOString(), durationMinutes: Number(form.get("durationMinutes")),
      endsAt: endsAt ? endOfDeviceDay(endsAt, true) : undefined
    }));
    await agreementDetail(id, root);
  });
}
