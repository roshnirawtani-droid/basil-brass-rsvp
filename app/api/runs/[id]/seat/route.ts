import { z } from "zod";
import { safe, json, notFound, hostAuth } from "@/lib/http";
import { getRun, lockRunWait, saveRun, unlockRun } from "@/lib/store";
import { hostSeatAction } from "@/lib/rules";
import { buildReport } from "@/lib/report";
import { emailHost, finalMail } from "@/lib/emails";

export const dynamic = "force-dynamic";

const Body = z.object({ guest_id: z.string().min(1), action: z.enum(["cancel", "promote"]) });

export const POST = safe(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const denied = hostAuth(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ ok: false, error: 'Body must be {"guest_id": string, "action": "cancel"|"promote"}.' }, 400);
  if (!(await getRun(id))) return notFound(id);
  if (!(await lockRunWait(id))) return json({ ok: false, error: "Run is busy. Try again in a few seconds." }, 423);
  try {
    const run = await getRun(id);
    if (!run) return notFound(id);
    if (run.status !== "closed") return json({ ok: false, error: "Seats can only be changed after the run is closed." }, 409);
    const r = hostSeatAction(run, parsed.data.guest_id, parsed.data.action);
    if (!r.ok) return json({ ok: false, error: r.error }, 409);
    run.final = r.final;
    run.report = buildReport(run.guests, r.final);
    run.log.push({ at: new Date().toISOString(), type: "info", message: `Host ${parsed.data.action} ${parsed.data.guest_id}` });
    const sent = await emailHost(run, run.event.host_email, finalMail(run, run.report, true));
    await saveRun(run);
    return json({ ok: true, final: run.final, report: run.report, host_emailed: sent });
  } finally {
    await unlockRun(id).catch(() => {});
  }
});
