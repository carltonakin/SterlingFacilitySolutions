import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env, integrations } from "../config/env.js";
import { HttpError } from "../lib/http-error.js";

let client: SupabaseClient | undefined;

export function privateSupabase() {
  if (!integrations.supabase || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new HttpError(503, "Private storage and realtime are unavailable.", "SUPABASE_UNAVAILABLE");
  }
  client ??= createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, options) => fetch(input, { ...options, signal: AbortSignal.timeout(10_000) }) }
  });
  return client;
}
