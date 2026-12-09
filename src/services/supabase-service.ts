import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env, integrations } from "../config/env.js";
import { HttpError } from "../lib/http-error.js";

let client: SupabaseClient | undefined;
let transferClient: SupabaseClient | undefined;

export function privateSupabase({ largeTransfer = false } = {}) {
  if (!integrations.supabase || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new HttpError(503, "Private storage and realtime are unavailable.", "SUPABASE_UNAVAILABLE");
  }
  const cached = largeTransfer ? transferClient : client;
  if (cached) return cached;
  const timeoutMs = largeTransfer ? 120_000 : 10_000;
  const created = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, options) => {
      const timeout = AbortSignal.timeout(timeoutMs);
      const signal = options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
      return fetch(input, { ...options, signal });
    } }
  });
  if (largeTransfer) transferClient = created;
  else client = created;
  return created;
}
