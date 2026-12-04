import { safe, json } from "@/lib/http";
import { getMeta, ping, usingMemory } from "@/lib/store";
import { gmailMissing, gmailOk } from "@/lib/gmail";

export const dynamic = "force-dynamic";

const ALL_ENV = [
  "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN", "GMAIL_SENDER",
  "GEMINI_API_KEY", "GEMINI_MODEL", "GEMINI_FALLBACK_MODEL",
  "DATABASE_URL", "CRON_SECRET", "HOST_KEY", "APP_URL",
];

export const GET = safe(async () => {
  const missing_env = ALL_ENV.filter((k) => !process.env[k] && !(k === "DATABASE_URL" && process.env.POSTGRES_URL));
  let db = false;
  let db_error: string | undefined;
  try {
    db = await ping();
  } catch (e) {
    db_error = (e as Error).message;
  }
  let gmail = false;
  let gmail_error: string | undefined;
  let gmail_account: string | undefined;
  let sender_matches: boolean | undefined;
  if (gmailMissing().length === 0) {
    const r = await gmailOk();
    gmail_account = r.account;
    sender_matches = !!r.account && r.account === (process.env.GMAIL_SENDER ?? "").trim().toLowerCase();
    gmail = r.ok && sender_matches;
    gmail_error = r.error ?? (r.ok && !sender_matches ? `GMAIL_SENDER does not match the authorised account (${r.account})` : undefined);
  } else gmail_error = `missing ${gmailMissing().join(", ")}`;

  // continuous monitoring: when did a tick last read the inbox?
  const ageSec = (iso?: string) => (iso ? Math.round((Date.now() - Date.parse(iso)) / 1000) : null);
  let lastTick: { at?: string; trigger?: string; inbox_ok?: boolean; errors?: string[] } | null = null;
  let lastInbox: { at?: string } | null = null;
  let lastCron: { at?: string } | null = null;
  if (db) {
    [lastTick, lastInbox, lastCron] = await Promise.all([
      getMeta<{ at: string; trigger: string; inbox_ok: boolean; errors: string[] }>("last_tick").catch(() => null),
      getMeta<{ at: string }>("last_inbox_ok").catch(() => null),
      getMeta<{ at: string }>("last_cron_tick").catch(() => null),
    ]);
  }
  const inboxAge = ageSec(lastInbox?.at);
  const cronAge = ageSec(lastCron?.at);
  const monitoring = {
    inbox_monitored: inboxAge !== null && inboxAge <= 180,
    last_inbox_read_at: lastInbox?.at ?? null,
    last_inbox_read_seconds_ago: inboxAge,
    last_cron_tick_at: lastCron?.at ?? null,
    last_cron_tick_seconds_ago: cronAge,
    cron_active: cronAge !== null && cronAge <= 180,
    last_tick_errors: lastTick?.errors ?? [],
  };
  let gemini = false;
  let gemini_error: string | undefined;
  if (process.env.GEMINI_API_KEY) {
    try {
      const model = process.env.GEMINI_MODEL || "gemini-3.5-flash";
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}`, {
        headers: { "x-goog-api-key": process.env.GEMINI_API_KEY },
        signal: AbortSignal.timeout(5000),
        cache: "no-store",
      });
      gemini = r.ok;
      if (!r.ok) gemini_error = `HTTP ${r.status}: ${((await r.json().catch(() => ({}))) as { error?: { message?: string } }).error?.message ?? ""}`.slice(0, 200);
    } catch (e) {
      gemini_error = (e as Error).message;
    }
  } else gemini_error = "GEMINI_API_KEY missing (keyword parser is used)";
  const required = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN", "GMAIL_SENDER", "GEMINI_API_KEY", "CRON_SECRET", "HOST_KEY"];
  const ok = db && gmail && gemini && !required.some((k) => missing_env.includes(k));
  return json({
    ok,
    redis: db, // spec field name; storage is Neon Postgres
    database: db,
    storage: usingMemory() ? "memory (local dev)" : "neon-postgres",
    gmail,
    gmail_account,
    sender_matches,
    gemini,
    missing_env,
    monitoring,
    ...(db_error ? { database_error: db_error } : {}),
    ...(gmail_error ? { gmail_error } : {}),
    ...(gemini_error ? { gemini_error } : {}),
  });
});
