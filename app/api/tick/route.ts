import { after } from "next/server";
import { safe, json } from "@/lib/http";
import { setNx } from "@/lib/store";
import { tick, type TickSummary } from "@/lib/tick";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** cron-job.org gives up after 30 s; answer by then and let a slow tick finish in the background. */
const RESPOND_WITHIN_MS = 20_000;

/**
 * GET /api/tick?key=<CRON_SECRET>  -> full tick (cron-job.org, every minute)
 * GET /api/tick[?run=<id>]          -> page-triggered tick, rate-limited to once per 20 s per run
 */
export const GET = safe(async (req: Request) => {
  const url = new URL(req.url);
  const key = url.searchParams.get("key") ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? null;
  const runId = url.searchParams.get("run") ?? undefined;
  const secret = process.env.CRON_SECRET;

  let trigger: "cron" | "page";
  if (key !== null) {
    if (!secret) return json({ ok: false, error: "CRON_SECRET is not configured on the server." }, 503);
    if (key !== secret) return json({ ok: false, error: "Wrong cron key." }, 401);
    trigger = "cron";
  } else {
    if (!(await setNx(`tickrl:${runId ?? "all"}`, 20))) {
      return json({ ok: true, skipped: true, reason: "rate-limited: at most one page-triggered tick per 20 s per run" });
    }
    trigger = "page";
  }

  const work = tick({ runId: trigger === "page" ? runId : undefined, trigger });
  after(() => work.catch((e) => console.error("[tick] background error", e)));
  const done = await Promise.race<TickSummary | null>([
    work,
    new Promise((r) => setTimeout(() => r(null), RESPOND_WITHIN_MS)),
  ]);
  if (!done) return json({ ok: true, trigger, still_running: true, note: "Tick continues in the background (max 60 s)." }, 202);
  return json({ ...done, trigger });
});

export const POST = GET;
