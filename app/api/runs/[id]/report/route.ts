import { safe, json, notFound } from "@/lib/http";
import { getRun } from "@/lib/store";

export const dynamic = "force-dynamic";

export const GET = safe(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const run = await getRun(id);
  if (!run) return notFound(id);
  if (!run.report) return json({ ok: false, error: "No final report yet: the run is still open." }, 409);
  return new Response(run.report, { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
});
