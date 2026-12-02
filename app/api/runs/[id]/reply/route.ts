import { z } from "zod";
import { safe, json, notFound, hostAuth } from "@/lib/http";
import { getRun, lockRunWait, saveRun, unlockRun } from "@/lib/store";
import { handleReply } from "@/lib/tick";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const Body = z.object({ guest_id: z.string().min(1), text: z.string().max(10000) });

/** Demo simulator: same AI + rules path as a real email reply. */
export const POST = safe(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const denied = hostAuth(req);
  if (denied) return denied;
  const { id } = await ctx.params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ ok: false, error: 'Body must be {"guest_id": string, "text": string}.' }, 400);
  if (!(await getRun(id))) return notFound(id);
  if (!(await lockRunWait(id))) return json({ ok: false, error: "Run is busy. Try again in a few seconds." }, 423);
  try {
    const run = await getRun(id);
    if (!run) return notFound(id);
    const g = run.guests.find((x) => x.guest_id === parsed.data.guest_id);
    if (!g) return json({ ok: false, error: `Unknown guest_id "${parsed.data.guest_id}".` }, 404);
    const out = await handleReply(run, g, parsed.data.text);
    await saveRun(run);
    return json({
      ok: true,
      guest_id: g.guest_id,
      parsed: out.parsed,
      note: out.note,
      ai_errors: out.ai_errors,
      guest: { response: g.response, optedOut: g.optedOut, plusOnes: g.plusOnes, dietary: g.people, clarifySent: g.clarifySent },
    });
  } finally {
    await unlockRun(id).catch(() => {});
  }
});
