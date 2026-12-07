import { env } from "../config/env.js";

export const adminBookingEvent = "OnlineBookingCreated";

type BookingMessage = {
  reference: string;
  service: string;
  scheduledStart: string;
  status: string;
  bookingId: string;
};

export function adminBookingMessage(payload: BookingMessage, appUrl = env.PUBLIC_APP_URL ?? env.APP_BASE_URL, zone = env.BUSINESS_TIMEZONE) {
  const formatter = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone: zone });
  const date = formatter.format(new Date(payload.scheduledStart));
  const portal = new URL("/portal.html", appUrl);
  portal.searchParams.set("booking", payload.bookingId);
  return `New cleaning booking ${payload.reference}. Service: ${payload.service}. Appointment: ${date}. Status: ${payload.status}. Review: ${portal.href}`;
}

export function adminBookingNotices(
  booking: { id: string; reference: string; scheduledStart: Date; status: string }, service: string, recipients: string[]
) {
  const payload = JSON.stringify({
    reference: booking.reference, scheduledStart: booking.scheduledStart.toISOString(), status: booking.status, service, bookingId: booking.id
  });
  return [...new Set(recipients)].map((recipient) => ({
    channel: "sms", eventType: adminBookingEvent, aggregateType: "Booking", aggregateId: booking.id, recipient, payload
  }));
}
