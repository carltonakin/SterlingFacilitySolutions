import type { NotificationOutbox, RealtimeOutbox } from "@prisma/client";
import { env, integrations, twilioSender } from "../config/env.js";
import { prisma } from "../lib/prisma.js";
import { storeQuotePdf } from "./quote-artifact.js";
import { privateSupabase } from "./supabase-service.js";
import { adminBookingEvent, adminBookingMessage } from "./booking-notice.js";
import { HttpError } from "../lib/http-error.js";

const retrySeconds = env.OUTBOX_RETRY_SETTINGS.split(",").map(Number);
const leaseMs = 120_000;
export const uncertainSms = "Twilio outcome is unknown. Check Twilio before retrying.";

class DeliveryError extends Error {
  constructor(public readonly retryable: boolean, message: string) { super(message); }
}

async function accepted(response: Response, provider: string) {
  if (!response.ok) {
    throw new DeliveryError(response.status === 429 || response.status >= 500, `${provider} returned HTTP ${response.status}.`);
  }
  return response;
}

const twilioEndpoint = () => `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages`;
const twilioHeaders = () => ({ authorization: "Basic " + Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString("base64") });

export async function sendNotification(event: NotificationOutbox, http = fetch) {
  if (event.channel === "storage") {
    await storeQuotePdf(event.aggregateId);
    return;
  }
  const payload = JSON.parse(event.payload) as { reference?: string; scheduledStart?: string; decision?: string; invoiceNumber?: string };
  const title = ({
    QuoteCreated: "Your cleaning estimate",
    BookingConfirmed: "Your cleaning is booked",
    ContractSent: "Your service agreement is ready to review",
    StaffAgreementSent: "Your staff agreement is ready to review",
    ScheduleRequestDecision: `Schedule request ${payload.decision?.toLowerCase() ?? "updated"}`,
    PaymentRecorded: "Payment recorded"
  } as Record<string, string>)[event.eventType] ?? "Service update";
  const reference = payload.reference ?? payload.invoiceNumber;
  const date = payload.scheduledStart
    ? new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: env.BUSINESS_TIMEZONE }).format(new Date(payload.scheduledStart))
    : undefined;
  const text = [env.BUSINESS_NAME, title, reference, date, new URL("/portal.html", env.APP_BASE_URL).href].filter(Boolean).join("\n");
  const signal = AbortSignal.timeout(10_000);
  if (event.channel === "sms") {
    const message = event.eventType === adminBookingEvent ? adminBookingMessage(JSON.parse(event.payload)) : text;
    const sender = twilioSender ?? "";
    const body = new URLSearchParams({ To: event.recipient, Body: message });
    body.set(sender.startsWith("MG") ? "MessagingServiceSid" : "From", sender);
    const result = await http(twilioEndpoint() + ".json", {
      method: "POST",
      headers: twilioHeaders(),
      body,
      signal
    }).catch(() => { throw new DeliveryError(false, uncertainSms); });
    if (result.status >= 500) throw new DeliveryError(false, uncertainSms);
    await accepted(result, "Twilio");
    const reply = await result.json().catch(() => null) as { sid?: string } | null;
    if (!reply?.sid || !/^SM[a-fA-F0-9]{32}$/.test(reply.sid)) throw new DeliveryError(false, uncertainSms);
    return reply.sid;
  }
  if (env.EMAIL_PROVIDER === "resend") {
    const result = await accepted(await http("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.EMAIL_API_KEY}`, "content-type": "application/json", "idempotency-key": event.id },
      body: JSON.stringify({ from: env.EMAIL_FROM, to: [event.recipient], subject: title, text }),
      signal
    }), "Resend");
    return (await result.json() as { id?: string }).id;
  }
  const result = await accepted(await http("https://api.sendgrid.com/v3/mail/send", {
    method: "POST",
    headers: { authorization: `Bearer ${env.EMAIL_API_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({
      from: { email: env.EMAIL_FROM }, personalizations: [{ to: [{ email: event.recipient }] }],
      subject: title, content: [{ type: "text/plain", value: text }]
    }),
    signal
  }), "SendGrid");
  return result.headers.get("x-message-id") ?? undefined;
}

export async function twilioDeliveryStatus(providerId: string) {
  if (!integrations.sms || !/^SM[a-fA-F0-9]{32}$/.test(providerId)) {
    throw new HttpError(409, "Twilio delivery status is unavailable.", "SMS_UNAVAILABLE");
  }
  const response = await fetch(twilioEndpoint() + "/" + providerId + ".json", {
    headers: twilioHeaders(), signal: AbortSignal.timeout(8000)
  }).catch(() => null);
  if (!response?.ok) throw new HttpError(502, "Twilio delivery status is temporarily unavailable.", "SMS_PROVIDER_ERROR");
  const message = await response.json() as { status?: string };
  if (message.status === "delivered") return "Delivered";
  if (message.status === "sent") return "Sent";
  if (["failed", "undelivered", "canceled"].includes(message.status ?? "")) return "Failed";
  return "Accepted";
}

async function publishRealtime(event: RealtimeOutbox) {
  const supabase = privateSupabase();
  const channel = supabase.channel(event.channel, { config: { private: true } });
  try {
    // Subscribers refetch their authorized SQL-backed records on every event and reconnect.
    await channel.httpSend("refresh", { id: event.id });
  } finally {
    await supabase.removeChannel(channel);
  }
}

const ready = (now: Date) => ({
  status: { in: ["Pending", "Retry", "Processing"] },
  nextAttemptAt: { lte: now }
});

export function deliveryOutcome(error: unknown, attempt: number, now = new Date()) {
  const delay = retrySeconds[attempt - 1];
  const status = delay !== undefined && (!(error instanceof DeliveryError) || error.retryable) ? "Retry" : "Failed";
  return {
    status,
    lastError: error instanceof DeliveryError ? error.message : "The provider request failed.",
    nextAttemptAt: new Date(now.getTime() + (delay ?? 0) * 1000),
    processedAt: status === "Failed" ? now : null
  };
}

export async function processNotification(event: NotificationOutbox, send = sendNotification, now = new Date()) {
  if (event.channel === "sms" && event.status === "Processing") {
    // A prior worker may have already sent this message. Do not resubmit on lease expiry.
    await prisma.notificationOutbox.updateMany({
      where: { id: event.id, status: "Processing", attempts: event.attempts, nextAttemptAt: { lte: now } },
      data: { status: "Failed", lastError: uncertainSms, processedAt: now }
    });
    return;
  }
  const claimed = await prisma.notificationOutbox.updateMany({
    where: { ...ready(now), id: event.id, attempts: event.attempts, status: event.status },
    data: { status: "Processing", nextAttemptAt: new Date(Date.now() + leaseMs), attempts: { increment: 1 }, cycleAttempts: { increment: 1 } }
  });
  if (!claimed.count) return;
  let providerId: string | undefined;
  let failure: ReturnType<typeof deliveryOutcome> | undefined;
  try { providerId = await send(event); }
  catch (error) { failure = deliveryOutcome(error, event.cycleAttempts + 1); }
  await prisma.$transaction(async (tx) => {
    const changed = await tx.notificationOutbox.updateMany({
      where: { id: event.id, attempts: event.attempts + 1, status: "Processing" },
      data: failure ?? { status: "Accepted", processedAt: new Date(), lastError: null, providerId }
    });
    if (!changed.count || event.channel === "storage") return;
    if (event.eventType === adminBookingEvent) {
      await tx.communicationLog.create({ data: {
        channel: "sms", direction: "Outbound", recipient: "Configured administrator", subject: event.eventType,
        deliveryStatus: failure?.status ?? "Accepted", providerId, bodySummary: event.id
      } });
      return;
    }
    const booking = event.aggregateType === "Booking" ? await tx.booking.findUnique({ where: { id: event.aggregateId } }) : null;
    const quoteId = event.aggregateType === "Quote" ? event.aggregateId : booking?.quoteId;
    const lead = quoteId ? await tx.lead.findFirst({ where: { quoteId } }) : null;
    const parent = event.aggregateType === "Payment" ? await tx.payment.findUnique({ where: { id: event.aggregateId } })
      : event.aggregateType === "ScheduleChangeRequest" ? await tx.scheduleChangeRequest.findUnique({ where: { id: event.aggregateId } })
      : event.aggregateType === "Contract" ? await tx.contract.findUnique({ where: { id: event.aggregateId } }) : null;
    await tx.communicationLog.create({ data: {
      leadId: lead?.id, clientId: lead?.clientId ?? booking?.clientId ?? parent?.clientId,
      channel: event.channel, direction: "Outbound", recipient: event.recipient,
      subject: event.eventType, deliveryStatus: failure?.status ?? "Accepted", providerId
    } });
  });
}

export async function drainOutbox() {
  const now = new Date();
  const channels = [
    ...(integrations.email ? ["email"] : []),
    ...(integrations.sms ? ["sms"] : []),
    ...(integrations.supabase ? ["storage"] : [])
  ];
  const notifications = channels.length ? await prisma.notificationOutbox.findMany({
    where: { ...ready(now), channel: { in: channels }, OR: [
      { eventType: { not: adminBookingEvent } },
      { eventType: adminBookingEvent, recipient: { in: integrations.adminSms ? env.ADMIN_SMS_RECIPIENTS : [] } }
    ] }, orderBy: { createdAt: "asc" }, take: 25
  }) : [];
  for (const event of notifications) await processNotification(event, sendNotification, now);
  if (!integrations.supabase) return;
  const realtime = await prisma.realtimeOutbox.findMany({ where: ready(now), orderBy: { createdAt: "asc" }, take: 25 });
  for (const event of realtime) {
    const claimed = await prisma.realtimeOutbox.updateMany({
      where: { ...ready(now), id: event.id, attempts: event.attempts },
      data: { status: "Processing", nextAttemptAt: new Date(Date.now() + leaseMs), attempts: { increment: 1 } }
    });
    if (!claimed.count) continue;
    let outcome;
    try {
      await publishRealtime(event);
      outcome = { status: "Accepted", processedAt: new Date(), lastError: null };
    } catch (error) {
      outcome = deliveryOutcome(error, event.attempts + 1);
    }
    await prisma.realtimeOutbox.updateMany({
      where: { id: event.id, attempts: event.attempts + 1, status: "Processing" }, data: outcome
    });
  }
}
