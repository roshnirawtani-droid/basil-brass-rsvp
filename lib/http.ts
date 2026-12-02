import { NextResponse } from "next/server";
import type { Run } from "./types";
import { maskEmail } from "./report";
import { StoreError } from "./store";

export const json = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

/** Wrap a route so it ALWAYS returns JSON, never an HTML 500 page. */
export function safe<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (e) {
      const msg = (e as Error)?.message || "Unexpected error";
      console.error("[route error]", e);
      if (e instanceof StoreError) return json({ ok: false, error: msg }, 503);
      return json({ ok: false, error: msg }, 500);
    }
  };
}

export function hostAuth(req: Request): Response | null {
  const key = process.env.HOST_KEY;
  if (!key) return json({ ok: false, error: "HOST_KEY is not configured on the server." }, 503);
  if (req.headers.get("x-host-key") !== key) return json({ ok: false, error: "Missing or wrong x-host-key header." }, 401);
  return null;
}

export const notFound = (id: string) => json({ ok: false, error: `Run "${id}" not found.` }, 404);

export function publicRun(run: Run) {
  return {
    id: run.id,
    event: run.event,
    createdAt: run.createdAt,
    closeAt: run.closeAt,
    closedAt: run.closedAt,
    status: run.status,
    warnings: run.warnings,
    final: run.final,
    guests: run.guests.map((g) => ({
      guest_id: g.guest_id,
      name: g.name,
      email: maskEmail(g.email),
      vip: g.vip,
      response: g.response,
      plusOnes: g.plusOnes,
      dietary: g.people,
      optedOut: g.optedOut,
      clarifySent: g.clarifySent,
      remindersSent: g.remindersSent,
      repliedAt: g.repliedAt,
      pendingAi: !!g.pending,
      replies: g.replies,
    })),
    log: [...run.log].reverse().map((l) => (l.type === "email" ? { ...l, to: maskEmail(l.to), body: l.body.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, (m) => maskEmail(m)) } : l)),
    report: run.report,
  };
}
