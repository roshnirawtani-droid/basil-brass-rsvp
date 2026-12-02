import { safe, json, notFound, publicRun } from "@/lib/http";
import { getRun } from "@/lib/store";

export const dynamic = "force-dynamic";

export const GET = safe(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const run = await getRun(id);
  if (!run) return notFound(id);
  return json({ ok: true, run: publicRun(run) });
});
