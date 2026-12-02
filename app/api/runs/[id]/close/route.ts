import { safe, json, notFound, hostAuth } from "@/lib/http";
import { getRun, lockRunWait, saveRun, unlockRun } from "@/lib/store";
import { closeRun } from "@/lib/tick";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const POST = safe(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const denied = hostAuth(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  if (!(await getRun(id))) return notFound(id);
  if (!(await lockRunWait(id))) return json({ ok: false, error: "Run is busy (another tick is running). Try again in a few seconds." }, 423);
  try {
    const run = await getRun(id);
    if (!run) return notFound(id);
    if (run.status === "closed") return json({ ok: false, error: "Run is already closed.", already_closed: true, report: run.report }, 409);
    await closeRun(run, "host clicked Close now");
    await saveRun(run);
    return json({ ok: true, status: run.status, report: run.report });
  } finally {
    await unlockRun(id).catch(() => {});
  }
});
