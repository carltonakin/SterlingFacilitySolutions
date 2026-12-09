import { Router } from "express";
import rateLimit from "express-rate-limit";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { env, integrations } from "../config/env.js";
import { localAdminEmail, localAdminSubject } from "../config/local-admin.js";
import { HttpError } from "../lib/http-error.js";
import { authenticate } from "../middleware/auth.js";
import { prisma } from "../lib/prisma.js";
import { privateSupabase } from "../services/supabase-service.js";
import { demoConfig, ownsDemoIdentity, providerForDemo, verifyTargets } from "../services/demo-admin.js";
import { endLocalAdminSession, localAdminRequest, seededLocalAdmin, startLocalAdminSession } from "../services/local-admin-auth.js";
import { endPortalAdminSession, isPortalAdminSubject, portalAdminCredential, startPortalAdminSession } from "../services/portal-admin-auth.js";

export const authRouter = Router();

const magicLinkLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 5, standardHeaders: "draft-8", legacyHeaders: false });
const passwordLoginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 5, standardHeaders: "draft-8", legacyHeaders: false });
const passwordCredentials = z.strictObject({
  username: z.string().trim().pipe(z.email().max(320)),
  password: z.string().min(1).max(128)
});

authRouter.post("/magic-link", magicLinkLimiter, async (request, response) => {
  const { email } = z.object({ email: z.email().max(320) }).parse(request.body);
  if (env.NODE_ENV === "development" && email.toLowerCase() === localAdminEmail) {
    throw new HttpError(400, "Refresh the portal and sign in with your username and password.", "PASSWORD_REQUIRED");
  }
  if (!integrations.supabase || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    throw new HttpError(503, "Refresh the portal and sign in with your username and password.", "AUTH_UNAVAILABLE");
  }
  const supabase = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
  });
  const { error } = await supabase.auth.signInWithOtp({
    email: email.toLowerCase(),
    options: { emailRedirectTo: new URL("/portal.html", env.APP_BASE_URL).href }
  });
  if (error) throw new HttpError(502, "The login email could not be sent.", "AUTH_PROVIDER_ERROR");
  response.status(202).json({ message: "Check your email for a secure sign-in link." });
});

authRouter.post("/password", passwordLoginLimiter, async (request, response) => {
  const input = passwordCredentials.safeParse(request.body);
  const failed = () => new HttpError(401, "Username or password is incorrect.", "PASSWORD_LOGIN_FAILED");
  if (!input.success) throw failed();
  const { username, password } = input.data;
  const email = username.toLowerCase();
  if (env.NODE_ENV === "development" && email === localAdminEmail) {
    if (!env.LOCAL_ADMIN_PASSWORD_HASH) {
      throw new HttpError(503, "Start the local administrator portal with npm run dev:local-admin and open the URL it prints.", "AUTH_UNAVAILABLE");
    }
    const accessToken = await startLocalAdminSession(request, email, password);
    if (!accessToken) throw failed();
    response.json({ data: { accessToken } });
    return;
  }
  if (env.NODE_ENV !== "development") {
    const credential = await portalAdminCredential(email);
    if (credential) {
      const accessToken = await startPortalAdminSession(credential, password);
      if (!accessToken) throw failed();
      response.json({ data: { accessToken } });
      return;
    }
  }
  if (!integrations.supabase || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    throw failed();
  }
  const publicAuth = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
  });
  const { data, error } = await publicAuth.auth.signInWithPassword({ email, password }).catch(() => { throw failed(); });
  if (error || !data.session) throw failed();
  response.json({ data: { accessToken: data.session.access_token } });
});

authRouter.delete("/password", async (request, response) => {
  const bearer = request.header("authorization");
  if (bearer?.startsWith("Bearer ")) await endPortalAdminSession(bearer.slice(7));
  response.status(204).end();
});

async function enabledDemoAccount() {
  if (!integrations.supabase || env.NODE_ENV === "production" || process.env.SEED_DEMO_ADMIN !== "true") return;
  try {
    const config = demoConfig(process.env, "cleanup", env.SUPABASE_URL);
    const account = await prisma.demoAdminSeed.findUnique({ where: { email: config.email } });
    if (account?.status !== "Active" || account.supabaseOrigin !== config.origin || !account.supabaseSubject) return;
    await verifyTargets(config, providerForDemo());
    return account;
  } catch {
    return undefined;
  }
}

authRouter.get("/demo-password", async (_request, response) => {
  response.json({ data: { available: Boolean(await enabledDemoAccount()) } });
});

const demoLoginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 5, standardHeaders: "draft-8", legacyHeaders: false });
authRouter.get("/local-password", async (request, response) => {
  response.json({ data: { available: localAdminRequest(request) && Boolean(await seededLocalAdmin()) } });
});

authRouter.post("/local-password", passwordLoginLimiter, async (request, response) => {
  const input = passwordCredentials.or(z.strictObject({
    email: z.email().max(320),
    password: passwordCredentials.shape.password
  }).transform(({ email, password }) => ({ username: email, password }))).safeParse(request.body);
  const accessToken = input.success && await startLocalAdminSession(request, input.data.username, input.data.password);
  if (!accessToken) throw new HttpError(401, "Username or password is incorrect.", "LOCAL_LOGIN_FAILED");
  response.json({ data: { accessToken } });
});

authRouter.delete("/local-password", (request, response) => {
  const bearer = request.header("authorization");
  if (bearer?.startsWith("Bearer ")) endLocalAdminSession(request, bearer.slice(7));
  response.status(204).end();
});

authRouter.post("/demo-password", demoLoginLimiter, async (request, response) => {
  const account = await enabledDemoAccount();
  const input = z.strictObject({ email: z.email().max(320), password: z.string().min(1).max(72) }).safeParse(request.body);
  const unavailable = () => new HttpError(401, "Demo sign-in failed.", "DEMO_LOGIN_FAILED");
  if (!account || !input.success || input.data.email.toLowerCase() !== account.email || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
    throw unavailable();
  }
  const publicAuth = createClient(env.SUPABASE_URL, env.SUPABASE_ANON_KEY, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
  });
  const { data, error } = await publicAuth.auth.signInWithPassword(input.data).catch(() => { throw unavailable(); });
  if (error || !data.session || data.user?.id !== account.supabaseSubject || !ownsDemoIdentity(data.user, account.email, account.owner)) {
    throw unavailable();
  }
  response.json({ data: { accessToken: data.session.access_token } });
});

authRouter.get("/profile", authenticate, async (request, response) => {
  const userId = request.auth!.userId;
  const [profile, staff] = await Promise.all([
    prisma.userProfile.findUnique({ where: { userId } }),
    prisma.staffProfile.findUnique({ where: { userId }, select: { approvalStatus: true } })
  ]);
  response.setHeader("Cache-Control", "private, no-store");
  response.json({ data: { ...request.auth, profile, staff } });
});

authRouter.post("/realtime", authenticate, async (request, response) => {
  const identity = request.auth!;
  if (identity.subject === localAdminSubject || isPortalAdminSubject(identity.subject)) {
    response.json({ data: { topics: [] } });
    return;
  }
  const topics = new Set<string>();
  if (identity.roles.includes("Admin")) topics.add("private:admin:dispatch");
  const jobIds = new Set<string>();
  if (identity.roles.includes("Cleaner")) {
    const staff = await prisma.staffProfile.findFirst({ where: { userId: identity.userId, approvalStatus: "Approved" } });
    if (staff) {
      topics.add(`private:staff:${staff.id}`);
      const assignments = await prisma.jobAssignment.findMany({ where: { staffId: staff.id, status: "Assigned" }, take: 75, orderBy: { assignedAt: "desc" }, select: { jobId: true } });
      assignments.forEach(({ jobId }) => jobIds.add(jobId));
    }
  }
  const clients = await prisma.client.findMany({ where: { userId: identity.userId }, select: { id: true } });
  const jobs = await prisma.job.findMany({
    where: { OR: [{ id: { in: [...jobIds] } }, { clientId: { in: clients.map(({ id }) => id) } }], status: { notIn: ["Cancelled", "Completed"] } },
    select: { id: true }, take: 75, orderBy: { scheduledStart: "asc" }
  });
  jobs.forEach(({ id }) => topics.add(`private:job:${id}`));
  response.setHeader("Cache-Control", "no-store");
  if (!topics.size) {
    response.json({ data: { topics: [] } });
    return;
  }
  const expiresAt = new Date(Date.now() + 120_000).toISOString();
  const { error } = await privateSupabase().from("sterling_realtime_grants").upsert(
    [...topics].map((topic) => ({ subject: identity.subject, topic, expires_at: expiresAt })),
    { onConflict: "subject,topic" }
  );
  if (error) throw new HttpError(502, "Unable to authorize live updates.", "REALTIME_UNAVAILABLE");
  response.json({ data: { topics: [...topics], url: env.SUPABASE_URL, key: env.SUPABASE_ANON_KEY } });
});
