const serviceSelect = document.getElementById("booking-service");
const calendar = document.getElementById("booking-calendar");
const calendarDays = document.getElementById("appointment-days");
const calendarMessage = document.getElementById("calendar-message");
const timeSelect = document.getElementById("booking-time");
const previousMonth = document.getElementById("month-previous");
const nextMonth = document.getElementById("month-next");
const guestForm = document.getElementById("guest-booking-form");
const review = document.getElementById("booking-review");
const feedback = document.getElementById("booking-feedback");
const confirm = document.getElementById("booking-confirm");
const dateKey = (date) => date.toISOString().slice(0, 10);
const dateLabel = new Intl.DateTimeFormat("en-US", { dateStyle: "full", timeZone: "UTC" });
const monthLabel = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const todayDevice = new Date();
let month = new Date(Date.UTC(todayDevice.getFullYear(), todayDevice.getMonth(), 1));
let bookingToday;
let latestDay;
let selectedDay;
let availabilityDays = {};
let timezone;
let pendingSlots;
let bookingDraft;
let lastRequest;
let submitted = false;

function moveMonth(amount) {
  return new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + amount, 1));
}

function clearReview() {
  review.hidden = true;
  bookingDraft = undefined;
}

function selectDay(day) {
  selectedDay = day;
  clearReview();
  renderDays(day);
  const formatter = new Intl.DateTimeFormat("en-US", { timeStyle: "short", timeZone: timezone });
  timeSelect.innerHTML = '<option value="">Choose a time</option>' + availabilityDays[day].map(({ start, end }) =>
    `<option value="${escapeHtml(start)}">${formatter.format(new Date(start))} to ${formatter.format(new Date(end))}</option>`).join("");
  document.getElementById("booking-time-label").hidden = false;
  setResult(calendarMessage, `Selected ${dateLabel.format(new Date(day + "T12:00:00Z"))}.`);
}

function renderDays(focusDay) {
  const firstAvailable = selectedDay ?? Object.keys(availabilityDays)[0];
  const blanks = '<span aria-hidden="true"></span>'.repeat(month.getUTCDay());
  const days = Array.from({ length: new Date(moveMonth(1) - 86_400_000).getUTCDate() }, (_, index) => {
    const number = index + 1;
    const date = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), number));
    const day = dateKey(date);
    const ready = Boolean(availabilityDays[day]);
    const selected = selectedDay === day;
    return `<button type="button" class="calendar-day" data-day="${day}" aria-label="${dateLabel.format(date)}${ready ? "" : ", unavailable"}"
      aria-pressed="${selected}" ${day === bookingToday ? 'aria-current="date"' : ""} ${ready ? "" : "disabled"}
      tabindex="${day === (focusDay ?? firstAvailable) ? 0 : -1}">${number}</button>`;
  });
  calendarDays.innerHTML = blanks + days.join("");
  calendarDays.querySelectorAll("button:not([disabled])").forEach((button) =>
    button.addEventListener("click", () => selectDay(button.dataset.day)));
  if (focusDay) calendarDays.querySelector(`[data-day="${focusDay}"]`)?.focus();
}

async function refreshAppointmentMonth() {
  selectedDay = undefined;
  availabilityDays = {};
  timeSelect.value = "";
  document.getElementById("booking-time-label").hidden = true;
  clearReview();
  calendar.hidden = !serviceSelect.value;
  pendingSlots?.abort();
  if (!serviceSelect.value || submitted) return;
  document.getElementById("calendar-month").textContent = monthLabel.format(month);
  setResult(calendarMessage, "Checking appointments…");
  renderDays();
  const controller = new AbortController();
  pendingSlots = controller;
  const query = new URLSearchParams({ serviceId: serviceSelect.value, from: dateKey(month), to: dateKey(new Date(moveMonth(1) - 86_400_000)) });
  try {
    const { data } = await api("/api/bookings/online/availability?" + query, { signal: controller.signal });
    if (controller.signal.aborted) return;
    const firstVisit = !bookingToday;
    bookingToday = data.today;
    latestDay = data.last;
    timezone = data.timezone;
    const expectedMonth = bookingToday.slice(0, 7) + "-01";
    if (firstVisit && expectedMonth !== dateKey(month)) {
      month = new Date(expectedMonth + "T00:00:00Z");
      return refreshAppointmentMonth();
    }
    availabilityDays = data.days;
    previousMonth.disabled = dateKey(month) <= expectedMonth;
    nextMonth.disabled = dateKey(moveMonth(1)) > latestDay;
    const zone = document.getElementById("booking-zone");
    zone.textContent = "Appointment times use " + timezone.replaceAll("_", " ") + ".";
    zone.hidden = false;
    renderDays();
    setResult(calendarMessage, Object.keys(availabilityDays).length ? "Choose an available day." : "There are no online appointments this month.");
  } catch (error) {
    if (!controller.signal.aborted) setResult(calendarMessage, error.message, true);
  }
}

calendarDays.addEventListener("keydown", (event) => {
  const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, Home: -31, End: 31 };
  const offset = offsets[event.key];
  if (!offset || !event.target.dataset.day) return;
  event.preventDefault();
  const available = [...calendarDays.querySelectorAll("button:not([disabled])")];
  const current = available.indexOf(event.target);
  let button;
  if (Math.abs(offset) === 1 || Math.abs(offset) === 31) {
    button = available[Math.min(available.length - 1, Math.max(0, current + offset))];
  } else {
    const desired = Date.parse(event.target.dataset.day) + offset * 86_400_000;
    const ordered = offset > 0 ? available : [...available].reverse();
    button = ordered.find((item) => offset > 0 ? Date.parse(item.dataset.day) >= desired : Date.parse(item.dataset.day) <= desired);
  }
  if (button) {
    event.target.tabIndex = -1;
    button.tabIndex = 0;
    button.focus();
  }
});

previousMonth.addEventListener("click", () => { month = moveMonth(-1); refreshAppointmentMonth(); });
nextMonth.addEventListener("click", () => { month = moveMonth(1); refreshAppointmentMonth(); });
serviceSelect.addEventListener("change", refreshAppointmentMonth);
guestForm.addEventListener("input", clearReview);
timeSelect.addEventListener("change", clearReview);
guestForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!selectedDay || !timeSelect.value) {
    setResult(feedback, "Choose a cleaning service, day and available time first.", true);
    (selectedDay ? timeSelect : calendarDays.querySelector("[tabindex='0']") ?? serviceSelect).focus();
    return;
  }
  const { contactName, contactEmail, contactPhone, address1, address2, city, region, postalCode, notes, website } = formObject(guestForm);
  bookingDraft = { serviceId: serviceSelect.value, appointmentDate: selectedDay, scheduledStart: timeSelect.value,
    contactName, contactEmail, contactPhone, property: { address1, address2, city, region, postalCode }, notes, website };
  const items = [
    ["Service", serviceSelect.selectedOptions[0].textContent],
    ["Appointment", dateLabel.format(new Date(selectedDay + "T12:00:00Z")) + " · " + timeSelect.selectedOptions[0].textContent],
    ["Service address", [address1, address2, city, region, postalCode].filter(Boolean).join(", ")],
    ["Contact", contactName + " · " + contactEmail + " · " + contactPhone]
  ];
  document.getElementById("booking-summary").innerHTML = items.map(([term, value]) => `<dt>${term}</dt><dd>${escapeHtml(value)}</dd>`).join("");
  setResult(feedback, "");
  review.hidden = false;
  review.focus();
});

confirm.addEventListener("click", async () => {
  const draft = bookingDraft;
  if (!draft || submitted) return;
  const serialized = JSON.stringify(draft);
  if (lastRequest?.serialized !== serialized) lastRequest = { serialized, key: crypto.randomUUID() };
  const controls = [...guestForm.elements, serviceSelect, timeSelect, previousMonth, nextMonth, ...calendarDays.querySelectorAll("button")];
  const enabled = controls.filter((field) => !field.disabled);
  enabled.forEach((field) => { field.disabled = true; });
  confirm.disabled = true;
  setResult(feedback, "Submitting your appointment…");
  try {
    const { data } = await api("/api/bookings/online", { method: "POST", body: JSON.stringify({ ...draft, idempotencyKey: lastRequest.key }) });
    submitted = true;
    clearReview();
    setResult(feedback, "Booking " + data.reference + " · " + data.status + ". Keep this reference for your records.");
    feedback.focus();
  } catch (error) {
    setResult(feedback, error.message, true);
    enabled.forEach((field) => { field.disabled = false; });
    confirm.disabled = false;
    if (error.code === "SLOT_UNAVAILABLE") await refreshAppointmentMonth();
  }
});

async function collectBookableServices() {
  try {
    const { data } = await api("/api/public/services");
    serviceSelect.innerHTML = '<option value="">Select a cleaning service</option>' + data.map(({ id, name }) => `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join("");
    const initial = data.find(({ slug }) => slug === new URLSearchParams(location.search).get("service"));
    if (initial) {
      serviceSelect.value = initial.id;
      await refreshAppointmentMonth();
    }
    if (!data.length) setResult(document.getElementById("service-message"), "Online booking is temporarily unavailable.");
  } catch (error) {
    setResult(document.getElementById("service-message"), error.message, true);
  }
}

collectBookableServices();
