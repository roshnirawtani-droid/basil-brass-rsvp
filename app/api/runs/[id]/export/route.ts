import { safe, notFound } from "@/lib/http";
import { getRun } from "@/lib/store";
import { buildCsv } from "@/lib/report";

export const dynamic = "force-dynamic";

export const GET = safe(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  const run = await getRun(id);
  if (!run) return notFound(id);
  return new Response(buildCsv(run.guests, run.final), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${run.id}.csv"`,
      "Cache-Control": "no-store",
    },
  });
});
