const bookingAdminPath = "/api/admin/online-bookings";
const bookingStates = ["Pending Confirmation", "Confirmed", "Completed", "Cancelled"];
const weekDays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const bookingOffice = { filters: {}, mode: "List", page: 1, id: null };
const bookingLinkKey = "sterling-booking-link";
const bookingLink = new URLSearchParams(location.search).get("booking");
if (/^[0-9a-f-]{36}$/i.test(bookingLink ?? "")) {
  localStorage.setItem(bookingLinkKey, JSON.stringify({ id: bookingLink, expiresAt: Date.now() + 20 * 60_000 }));
}

function savedBookingLink() {
  const value = JSON.parse(localStorage.getItem(bookingLinkKey) ?? "null");
  if (value?.expiresAt > Date.now()) return value.id;
  return null;
}

function dayInZone(value, timezone) {
  const format = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const year = format.formatToParts(new Date(value));
  const parts = Object.fromEntries(year.map(({ type, value: part }) => [type, part]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function officeDate(value, timezone, withDay = true) {
  return new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeStyle: "short", ...(withDay ? { dateStyle: "medium" } : {}) }).format(new Date(value));
}

async function onlineBookingsView(root) {
  bookingOffice.id ??= savedBookingLink();
  if (bookingOffice.id) {
    try {
      await bookingDetails(root, bookingOffice.id);
      localStorage.removeItem(bookingLinkKey);
      if (bookingLink) history.replaceState(null, "", location.pathname);
      return;
    } catch (error) {
      if (error.code !== "NOT_FOUND") throw error;
      bookingOffice.id = null;
      localStorage.removeItem(bookingLinkKey);
    }
  }
  const { mode, filters, page } = bookingOffice;
  const query = new URLSearchParams({ ...filters, page: String(page) });
  let month = filters.month || new Date().toISOString().slice(0, 7);
  if (mode === "Calendar") {
    const [year, number] = month.split("-").map(Number);
    query.set("from", month + "-01");
    query.set("to", new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10));
    query.set("pageSize", "100");
  }
  const [{ data, timezone, pagination }, { data: services }] = await Promise.all([
    request(bookingAdminPath + "?" + query), request("/api/public/services")
  ]);
  if (mode === "Calendar" && !filters.month) {
    month = dayInZone(new Date(), timezone).slice(0, 7);
    if (query.get("from") !== month + "-01") {
      bookingOffice.filters.month = month;
      return onlineBookingsView(root);
    }
  }
  const result = mode === "Calendar" ? bookingMonthGrid(data, month, timezone) :
    table(["Booking", "Service", "Customer", "Appointment", "Status"], data.map((row) => `<tr>
      <td>${bookingRowButton(row)}</td><td>${escapeHtml(row.service.name)}</td><td>${escapeHtml(row.contactName)}</td>
      <td>${officeDate(row.scheduledStart, timezone)}</td><td>${chip(row.status)}</td></tr>`));
  root.innerHTML = `<h2>Bookings</h2>
    <div class="portal-pagination"><button class="button button-small ${mode === "List" ? "" : "button-secondary"}" type="button" data-booking-mode="List">List</button>
    <button class="button button-small ${mode === "Calendar" ? "" : "button-secondary"}" type="button" data-booking-mode="Calendar">Calendar</button>
    <button class="button button-small button-secondary" type="button" data-booking-settings>Availability settings</button></div>
    <form class="data-card portal-form" data-booking-filters><div class="portal-filter-grid">
      ${mode === "Calendar" ? `<label>Month<input name="month" type="month" value="${escapeHtml(month)}" required></label>` : `
      <label>From date<input type="date" name="from" value="${escapeHtml(filters.from)}"></label>
      <label>To date<input type="date" name="to" value="${escapeHtml(filters.to)}"></label>`}
      <label>Service<select name="serviceId"><option value="">All services</option>${optionList(services, ({ id }) => id, ({ name }) => name, filters.serviceId)}</select></label>
      <label>Status<select name="status"><option value="">All statuses</option>${textOptions(bookingStates, filters.status)}</select></label></div>
      <button class="button button-small" type="submit">Apply filters</button><div class="inline-result" role="status"></div></form>
    <p class="portal-help">Times shown in ${escapeHtml(timezone.replaceAll("_", " "))}.</p><div data-booking-list>${result}</div>
    <div data-availability-settings></div>`;
  const redraw = () => onlineBookingsView(root).catch((error) => showAdminError(root, error));
  gridPages($("[data-booking-list]", root), bookingOffice, pagination, redraw);
  $("[data-booking-filters]", root).addEventListener("submit", (event) => {
    event.preventDefault();
    const newFilters = filterValue(event.currentTarget);
    if (newFilters.from && newFilters.to && newFilters.from > newFilters.to) {
      $("[role=status]", event.currentTarget).textContent = "Choose an end date on or after the start date.";
      return;
    }
    Object.assign(bookingOffice, { filters: newFilters, page: 1 });
    redraw();
  });
  root.querySelectorAll("[data-booking-mode]").forEach((button) => button.addEventListener("click", () => {
    const { serviceId, status } = bookingOffice.filters;
    Object.assign(bookingOffice, { mode: button.dataset.bookingMode, filters: Object.fromEntries(Object.entries({ serviceId, status }).filter(([, value]) => value)), page: 1 });
    redraw();
  }));
  root.querySelectorAll("[data-open-booking]").forEach((button) => button.addEventListener("click", () => {
    bookingOffice.id = button.dataset.openBooking;
    redraw();
  }));
  $("[data-booking-settings]", root).addEventListener("click", () => {
    const holder = $("[data-availability-settings]", root);
    bookingSettings(holder).then(() => holder.scrollIntoView({ block: "start" })).catch((error) => { holder.textContent = error.message; });
  });
}

function bookingRowButton(row) {
  return `<button class="button button-secondary button-small" type="button" data-open-booking="${escapeHtml(row.id)}">${escapeHtml(row.reference)}</button>`;
}

function bookingMonthGrid(rows, month, timezone) {
  const [year, number] = month.split("-").map(Number);
  const dates = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const firstDay = new Date(Date.UTC(year, number - 1, 1)).getUTCDay();
  const grouped = new Map();
  for (const row of rows) {
    const day = dayInZone(row.scheduledStart, timezone);
    if (!grouped.has(day)) grouped.set(day, []);
    grouped.get(day).push(row);
  }
  const heading = weekDays.map((day) => `<strong>${day.slice(0, 3)}</strong>`).join("");
  return `<div class="data-card office-month"><div class="office-month-grid">
    ${heading}${'<span aria-hidden="true"></span>'.repeat(firstDay)}
    ${Array.from({ length: dates }, (_, index) => {
      const day = index + 1;
      const events = grouped.get(month + "-" + String(day).padStart(2, "0")) ?? [];
      return `<section aria-label="${escapeHtml(month)} day ${day}"><strong>${day}</strong>
        ${events.map((booking) => `<div>${bookingRowButton(booking)}<small>${officeDate(booking.scheduledStart, timezone, false)} · ${escapeHtml(booking.status)}</small></div>`).join("")}</section>`;
    }).join("")}</div></div>`;
}

async function bookingDetails(root, id) {
  const { data: { booking, property, job, history: audit, timezone } } = await request(bookingAdminPath + "/" + id);
  const canChange = ["Pending Confirmation", "Confirmed"].includes(booking.status);
  const extraActions = [booking.status === "Confirmed" && new Date(booking.scheduledStart) <= new Date() ? "Complete" : "", canChange ? "Cancel" : ""].filter(Boolean);
  root.innerHTML = `<p><button class="button button-small button-secondary" type="button" data-booking-back>Back to bookings</button></p>
    <section class="data-card"><h2>${escapeHtml(booking.reference)} · ${escapeHtml(booking.service.name)}</h2>
      <p>${chip(booking.status)} · ${officeDate(booking.scheduledStart, timezone)} to ${officeDate(booking.scheduledEnd, timezone, false)}</p>
      <p><strong>${escapeHtml(booking.contactName)}</strong><br>${escapeHtml(booking.contactEmail)}<br>${escapeHtml(booking.contactPhone)}</p>
      <p>${escapeHtml([property?.address1, property?.address2, property?.city, property?.region, property?.postalCode].filter(Boolean).join(", "))}</p>
      ${booking.notes ? `<p class="contract-copy">${escapeHtml(booking.notes)}</p>` : ""}
      ${job ? `<p>Job ${escapeHtml(job.reference)} · ${chip(job.status)}</p>` : ""}
      <button type="button" class="button button-small button-secondary" data-booking-alerts>View booking SMS alerts</button>
      ${booking.status === "Pending Confirmation" ? '<form class="portal-form" data-confirm-booking><button class="button" type="submit">Confirm appointment</button><div class="inline-result" role="status"></div></form>' : ""}
      ${extraActions.length ? `<form class="portal-form" data-other-booking><div class="portal-filter-grid">
        <label>Booking action<select name="action">${textOptions(extraActions)}</select></label>
        <label>Reason<input name="reason" minlength="2" maxlength="500" required></label></div>
        <button class="button button-secondary" type="submit">Update booking</button><div class="inline-result" role="status"></div></form>` : ""}</section>
      ${canChange && ["Scheduled", "Assigned"].includes(job?.status) ? `<form class="data-card portal-form" data-move-booking><h3>Reschedule</h3>
        <label>New date<input type="date" name="day" min="${dayInZone(new Date(), timezone)}" required></label>
        <label>New time<select name="scheduledStart" required disabled><option value="">Choose a date first</option></select></label>
        <label>Reason<input name="reason" minlength="2" maxlength="500" required></label>
        <button class="button" type="submit">Save new appointment</button><div class="inline-result" role="status"></div></form>` : ""}
    <h3>Booking history</h3>${table(["Event", "Recorded"], audit.map((event) =>
      `<tr><td>${escapeHtml(event.action.replace("OnlineBooking", ""))}</td><td>${officeDate(event.createdAt, timezone)}</td></tr>`))}`;
  $("[data-booking-back]", root).addEventListener("click", () => {
    bookingOffice.id = null;
    onlineBookingsView(root).catch((error) => showAdminError(root, error));
  });
  $("[data-booking-alerts]", root).addEventListener("click", () => {
    Object.assign(adminViews.notifications, { filters: { bookingAlerts: "true", aggregateId: id }, page: 1 });
    $('#portal-nav [data-view="notifications"]').click();
  });
  const update = async (body) => {
    await request(bookingAdminPath + "/" + id + "/action", jsonRequest(body));
    await bookingDetails(root, id);
  };
  bindOperationForm(root, "[data-confirm-booking]", () => update({ action: "Confirm" }));
  bindOperationForm(root, "[data-other-booking]", (form) => update({ action: form.get("action"), reason: form.get("reason") }));
  bindOperationForm(root, "[data-move-booking]", (form) => update({ action: "Reschedule", day: form.get("day"), scheduledStart: form.get("scheduledStart"), reason: form.get("reason") }));
  const day = $("[data-move-booking] [name=day]", root);
  day?.addEventListener("change", () => {
    const select = $("[data-move-booking] [name=scheduledStart]", root);
    const queryDay = day.value;
    select.disabled = true;
    select.innerHTML = '<option value="">Checking availability</option>';
    if (!queryDay) return;
    portalAction($("[data-move-booking] [role=status]", root), async () => {
      const { data } = await request(bookingAdminPath + "/" + id + "/availability?" + new URLSearchParams({ from: queryDay, to: queryDay }));
      if (queryDay !== day.value) return;
      const times = data.days[queryDay] ?? [];
      select.innerHTML = '<option value="">Choose a time</option>' + optionList(times, ({ start }) => start, ({ start, end }) =>
        officeDate(start, data.timezone, false) + " to " + officeDate(end, data.timezone, false));
      select.disabled = !times.length;
      return times.length ? "Appointment times loaded." : "There are no open appointments on this date.";
    });
  });
}

const timeLabel = (minutes) => String(Math.floor(minutes / 60)).padStart(2, "0") + ":" + String(minutes % 60).padStart(2, "0");

async function bookingSettings(root) {
  const { data: { policy, hours, blackouts, timezone } } = await request(bookingAdminPath + "/settings");
  root.innerHTML = `<section class="data-card"><h3>Availability settings</h3><p>Business timezone ${escapeHtml(timezone)}.</p>
    <form class="portal-form" data-booking-policy>
      <div class="portal-filter-grid"><label>Minimum notice (minutes)<input name="leadMinutes" type="number" min="0" max="10080" value="${policy.leadMinutes}" required></label>
      <label>Days bookable ahead<input name="horizonDays" type="number" min="1" max="365" value="${policy.horizonDays}" required></label>
      <label>Minutes between start times<select name="slotMinutes">${textOptions(["15", "30", "60"], String(policy.slotMinutes))}</select></label></div>
      <label class="checkbox-label"><input type="checkbox" name="confirmImmediately" ${checked(policy.confirmImmediately)}> Confirm eligible bookings immediately</label>
      <h4>Weekly time windows</h4><div data-hours></div>
      <button class="button button-small button-secondary" type="button" data-add-hours>Add time window</button>
      <button class="button" type="submit">Save availability</button><div class="inline-result" role="status"></div></form>
    <h4>Blackout dates</h4>
    ${table(["Date", "Reason", "Action"], blackouts.map(({ day, reason }) => `<tr><td>${escapeHtml(day)}</td><td>${escapeHtml(reason)}</td>
      <td><button class="button button-small button-secondary" type="button" data-reopen="${escapeHtml(day)}">Reopen date</button></td></tr>`))}
    <form class="portal-form" data-close-day><div class="portal-filter-grid"><label>Date<input type="date" name="day" required></label>
      <label>Reason<input name="reason" maxlength="240"></label></div><button class="button button-secondary" type="submit">Add blackout date</button><div class="inline-result" role="status"></div></form>
    <div class="inline-result" data-blackout-result role="status"></div></section>`;
  const holder = $("[data-hours]", root);
  const add = (row) => {
    const section = document.createElement("div");
    section.className = "portal-filter-grid cms-block-editor";
    section.innerHTML = `<label>Day<select data-weekday>${optionList(weekDays.map((label, value) => ({ label, value: String(value) })), ({ value }) => value, ({ label }) => label, String(row.weekday))}</select></label>
      <label>Opening<input data-opening pattern="([01][0-9]|2[0-3]):[0-5][0-9]" value="${timeLabel(row.openMinute)}" required></label>
      <label>Closing<input data-closing pattern="([01][0-9]|2[0-3]):[0-5][0-9]|24:00" value="${timeLabel(row.endMinute)}" required></label>
      <label>Maximum simultaneous jobs<input type="number" data-capacity min="1" max="50" value="${row.capacity}" required></label>
      <button class="button button-small button-secondary" type="button" data-remove-window>Remove window</button>`;
    $("[data-remove-window]", section).addEventListener("click", () => section.remove());
    holder.append(section);
  };
  hours.forEach(add);
  $("[data-add-hours]", root).addEventListener("click", () => add({ weekday: 1, openMinute: 540, endMinute: 1020, capacity: 1 }));
  const minutes = (value) => { const [hour, minute] = value.split(":").map(Number); return hour * 60 + minute; };
  bindOperationForm(root, "[data-booking-policy]", async (form) => {
    const hours = [...holder.children].map((section) => ({
      weekday: Number($("[data-weekday]", section).value), openMinute: minutes($("[data-opening]", section).value),
      endMinute: minutes($("[data-closing]", section).value), capacity: Number($("[data-capacity]", section).value)
    }));
    await request(bookingAdminPath + "/settings", putCms({ hours, confirmImmediately: form.has("confirmImmediately"),
      leadMinutes: Number(form.get("leadMinutes")), horizonDays: Number(form.get("horizonDays")), slotMinutes: Number(form.get("slotMinutes")) }));
    return "Availability settings saved.";
  });
  bindOperationForm(root, "[data-close-day]", async (form) => {
    await request(bookingAdminPath + "/blackouts/" + form.get("day"), putCms({ closed: true, reason: form.get("reason") }));
    await bookingSettings(root);
  });
  root.querySelectorAll("[data-reopen]").forEach((button) => button.addEventListener("click", () => {
    portalAction($("[data-blackout-result]", root), async () => {
      await request(bookingAdminPath + "/blackouts/" + button.dataset.reopen, putCms({ closed: false }));
      await bookingSettings(root);
    });
  }));
}
