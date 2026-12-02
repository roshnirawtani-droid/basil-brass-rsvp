import { safe, json } from "@/lib/http";
import { listRuns } from "@/lib/store";

export const dynamic = "force-dynamic";

export const GET = safe(async () => {
  const runs = await listRuns(100);
  return json({
    ok: true,
    runs: runs.map((r) => ({
      id: r.id,
      event_id: r.event.event_id,
      event_name: r.event.event_name,
      status: r.status,
      createdAt: r.createdAt,
      closeAt: r.closeAt,
      guests: r.guests.length,
      replied: r.guests.filter((g) => g.response !== "none").length,
    })),
  });
});
