import { safe, json } from "@/lib/http";
import { ping, usingMemory } from "@/lib/store";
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
  if (gmailMissing().length === 0) {
    const r = await gmailOk();
    gmail = r.ok;
    gmail_error = r.error;
  } else gmail_error = `missing ${gmailMissing().join(", ")}`;
  let gemini = false;
  let gemini_error: string | undefined;
  if (process.env.GEMINI_API_KEY) {
    try {
      const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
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
    gemini,
    missing_env,
    ...(db_error ? { database_error: db_error } : {}),
    ...(gmail_error ? { gmail_error } : {}),
    ...(gemini_error ? { gemini_error } : {}),
  });
});
