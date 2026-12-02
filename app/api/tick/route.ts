import { safe, json } from "@/lib/http";
import { setNx } from "@/lib/store";
import { tick } from "@/lib/tick";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/tick?key=<CRON_SECRET>  -> full tick (cron-job.org, every minute)
 * GET /api/tick[?run=<id>]          -> page-triggered tick, rate-limited to once per 20 s per run
 */
export const GET = safe(async (req: Request) => {
  const url = new URL(req.url);
  const key = url.searchParams.get("key") ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
  const runId = url.searchParams.get("run") ?? undefined;
  const secret = process.env.CRON_SECRET;
  if (key !== null) {
    if (!secret) return json({ ok: false, error: "CRON_SECRET is not configured on the server." }, 503);
    if (key !== secret) return json({ ok: false, error: "Wrong cron key." }, 401);
    const summary = await tick();
    return json({ ...summary, trigger: "cron" });
  }
  // page trigger: rate-limited
  if (!(await setNx(`tickrl:${runId ?? "all"}`, 20))) {
    return json({ ok: true, skipped: true, reason: "rate-limited: at most one page-triggered tick per 20 s per run" });
  }
  const summary = await tick({ runId });
  return json({ ...summary, trigger: "page" });
});

export const POST = GET;
