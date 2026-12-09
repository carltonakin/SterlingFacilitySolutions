import dotenv from "dotenv";
import { z } from "zod";
import { localAdminPasswordFormat } from "./local-admin.js";

dotenv.config({ quiet: true });

const emptyToUndefined = (value: unknown) => value === "" ? undefined : value;
const optionalString = z.preprocess(emptyToUndefined, z.string().trim().min(1).optional());
const maxWebsiteVideoBytes = 100 * 1024 * 1024;

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.string().trim().default("3000").transform((value, context) => {
    if (value.startsWith("\\\\.\\pipe\\")) return value;
    const port = Number(value);
    if (/^\d+$/.test(value) && port >= 1 && port <= 65535) return port;
    context.addIssue({ code: "custom", message: "Expected a TCP port or an IIS named pipe. On IIS, check the port assigned by HttpPlatformHandler." });
    return z.NEVER;
  }),
  APP_BASE_URL: z.string().url().default("http://localhost:3000"),
  DATABASE_URL: z.string().min(1),
  BUSINESS_NAME: z.string().min(1).default("Sterling Facility Solutions"),
  BUSINESS_TIMEZONE: z.string().min(1).default("America/New_York"),
  BUSINESS_CURRENCY: z.string().length(3).default("USD"),
  BUSINESS_PHONE: optionalString,
  BUSINESS_EMAIL: optionalString,
  BUSINESS_ADDRESS: optionalString,
  BUSINESS_HOURS: optionalString,
  IP_HASH_SALT: optionalString,
  SUPABASE_URL: z.preprocess(emptyToUndefined, z.url().transform((url) => url.replace(/\/$/, "")).optional()),
  SUPABASE_ANON_KEY: optionalString,
  SUPABASE_SERVICE_ROLE_KEY: optionalString,
  SUPABASE_STORAGE_BUCKET: z.string().default("sterling-private"),
  LOCAL_ADMIN_PASSWORD_HASH: z.preprocess(emptyToUndefined, z.string().regex(localAdminPasswordFormat).optional()),
  EMAIL_PROVIDER: z.enum(["disabled", "sendgrid", "resend"]).default("disabled"),
  EMAIL_API_KEY: optionalString,
  EMAIL_FROM: optionalString,
  TWILIO_ACCOUNT_SID: optionalString,
  TWILIO_AUTH_TOKEN: optionalString,
  TWILIO_FROM: optionalString,
  TWILIO_FROM_NUMBER_OR_MESSAGING_SERVICE_SID: optionalString,
  SMS_PROVIDER: z.preprocess(emptyToUndefined, z.enum(["disabled", "twilio"]).optional()),
  SMS_ENABLED: z.preprocess(emptyToUndefined, z.enum(["true", "false"]).transform((value) => value === "true").optional()),
  ADMIN_SMS_RECIPIENTS: z.string().default("").transform((value) => [...new Set(value.split(",").map((phone) => phone.trim()).filter(Boolean))])
    .pipe(z.array(z.string().regex(/^\+[1-9]\d{7,14}$/)).max(10)),
  PUBLIC_APP_URL: z.preprocess(emptyToUndefined, z.url().optional()),
  MAP_PROVIDER_KEY: optionalString,
  MAPS_LINKS_ENABLED: z.enum(["true", "false"]).default("false").transform((value) => value === "true"),
  CLOCK_COORDINATE_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
  GOOGLE_REVIEWS_CONFIGURATION: z.preprocess(emptyToUndefined, z.string().trim().regex(/^[A-Za-z0-9_-]{1,250}$/).optional()),
  GOOGLE_PLACES_API_KEY: optionalString,
  GEOFENCE_RADIUS_METERS: z.coerce.number().int().positive().default(150),
  UPLOAD_SIZE_LIMIT: z.coerce.number().int().positive().default(10_485_760),
  WEBSITE_VIDEO_SIZE_LIMIT: z.coerce.number().int().min(1024).max(maxWebsiteVideoBytes).default(maxWebsiteVideoBytes),
  OUTBOX_RETRY_SETTINGS: z.string().regex(/^\d+(,\d+)*$/).default("5,30,120,600"),
  TRUST_PROXY: z.enum(["true", "false"]).default("false").transform((value) => value === "true")
}).superRefine((value, context) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value.BUSINESS_TIMEZONE });
  } catch {
    context.addIssue({ code: "custom", path: ["BUSINESS_TIMEZONE"], message: "Use an IANA time zone." });
  }
  if (value.NODE_ENV === "production" && (!value.APP_BASE_URL.startsWith("https://") ||
      !/;encrypt=true(?:;|$)/i.test(value.DATABASE_URL) ||
      /;trustServerCertificate=(?:true|yes)(?:;|$)/i.test(value.DATABASE_URL))) {
    context.addIssue({ code: "custom", message: "Production requires an HTTPS application URL and certificate-validated SQL Server TLS." });
  }
  const supabase = [value.SUPABASE_URL, value.SUPABASE_ANON_KEY, value.SUPABASE_SERVICE_ROLE_KEY];
  if (value.LOCAL_ADMIN_PASSWORD_HASH && (value.NODE_ENV !== "development" || value.TRUST_PROXY || typeof value.PORT !== "number" ||
      value.APP_BASE_URL !== `http://127.0.0.1:${value.PORT}` ||
      !/^sqlserver:\/\/(?:127\.0\.0\.1|localhost)(?::\d+|\\[^;]+)?;/i.test(value.DATABASE_URL))) {
    context.addIssue({ code: "custom", path: ["LOCAL_ADMIN_PASSWORD_HASH"], message: "Local admin sign-in requires loopback app and SQL Server addresses in unproxied development." });
  }
  if (supabase.some(Boolean) && !supabase.every(Boolean)) {
    context.addIssue({ code: "custom", message: "Supabase configuration must include URL, anon key, and service-role key." });
  }
  if (value.EMAIL_PROVIDER !== "disabled" && (!value.EMAIL_API_KEY || !value.EMAIL_FROM)) {
    context.addIssue({ code: "custom", message: "Configured email provider requires EMAIL_API_KEY and EMAIL_FROM." });
  }
  const sender = value.TWILIO_FROM_NUMBER_OR_MESSAGING_SERVICE_SID ?? value.TWILIO_FROM;
  const twilio = [value.TWILIO_ACCOUNT_SID, value.TWILIO_AUTH_TOKEN, sender];
  if ((twilio.some(Boolean) || value.SMS_ENABLED) && value.SMS_PROVIDER !== "disabled" && !twilio.every(Boolean)) {
    context.addIssue({ code: "custom", message: "Twilio configuration must include account SID, auth token, and from number." });
  }
  if (value.TWILIO_FROM_NUMBER_OR_MESSAGING_SERVICE_SID && !/^(?:\+[1-9]\d{7,14}|MG[a-fA-F0-9]{32})$/.test(value.TWILIO_FROM_NUMBER_OR_MESSAGING_SERVICE_SID)) {
    context.addIssue({ code: "custom", path: ["TWILIO_FROM_NUMBER_OR_MESSAGING_SERVICE_SID"], message: "Use an E.164 phone or a Twilio Messaging Service SID." });
  }
  if (value.PUBLIC_APP_URL && (!/^https?:\/\//.test(value.PUBLIC_APP_URL) || (value.NODE_ENV === "production" && !value.PUBLIC_APP_URL.startsWith("https://")))) {
    context.addIssue({ code: "custom", path: ["PUBLIC_APP_URL"], message: "Use an HTTPS public application URL for production." });
  }
  if (Boolean(value.GOOGLE_REVIEWS_CONFIGURATION) !== Boolean(value.GOOGLE_PLACES_API_KEY)) {
    context.addIssue({ code: "custom", message: "Google reviews require a Places API key and the approved business Place ID." });
  }
});

// HttpPlatformHandler assigns the backend port. Read it directly so a stale
// PORT value or an unexpanded IIS placeholder cannot override the listener.
const platformPort = process.env.HTTP_PLATFORM_PORT?.trim();
const parsed = schema.safeParse({ ...process.env, PORT: platformPort || process.env.PORT });
if (!parsed.success) {
  const details = parsed.error.issues.map((issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`).join("; ");
  throw new Error(`Invalid environment configuration: ${details}`);
}

export const env = parsed.data;
export const twilioSender = env.TWILIO_FROM_NUMBER_OR_MESSAGING_SERVICE_SID ?? env.TWILIO_FROM;
export const integrations = {
  supabase: Boolean(env.SUPABASE_URL && env.SUPABASE_ANON_KEY && env.SUPABASE_SERVICE_ROLE_KEY),
  email: env.EMAIL_PROVIDER !== "disabled",
  sms: env.SMS_PROVIDER !== "disabled" && env.SMS_ENABLED !== false && Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && twilioSender),
  adminSms: env.SMS_PROVIDER === "twilio" && env.SMS_ENABLED === true && env.ADMIN_SMS_RECIPIENTS.length > 0,
  maps: Boolean(env.MAP_PROVIDER_KEY),
  googleReviews: Boolean(env.GOOGLE_REVIEWS_CONFIGURATION && env.GOOGLE_PLACES_API_KEY)
} as const;
