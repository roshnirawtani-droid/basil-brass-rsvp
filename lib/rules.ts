/**
 * "Code decides": every decision lives here as plain, deterministic, unit-tested functions.
 */
import type { EmailKind, FinalEntry, FinalStatus, Guest, Parsed, Person, Run } from "./types";

export const MAX_REMINDERS = 2;
export const MAX_PLUS_ONES = 10;
export const MAX_AI_TRIES = 3;

// ---------------------------------------------------------------------------
// Guardrails on the AI output
// ---------------------------------------------------------------------------
export function sanitizeParsed(p: Parsed): Parsed {
  const intent = p.opt_out ? "declined" : p.intent;
  let plus = Math.round(Number(p.plus_ones) || 0);
  plus = Math.max(0, Math.min(MAX_PLUS_ONES, plus));
  if (intent !== "attending") plus = 0;
  const src = Array.isArray(p.people) ? p.people : [];
  const guestP = src.find((x) => x?.who === "guest") ?? src[0];
  const others = src.filter((x) => x !== guestP);
  const people: Person[] = [];
  const norm = (x: Partial<Person> | undefined, who: Person["who"]): Person => ({
    who,
    food: x?.food ?? null,
    allergies: Array.from(
      new Set((x?.allergies ?? []).map((a) => String(a).toLowerCase().trim()).filter(Boolean)),
    ).slice(0, 10),
  });
  people.push(norm(guestP, "guest"));
  for (let i = 0; i < plus; i++) people.push(norm(others[i], "plus_one"));
  return {
    intent,
    opt_out: !!p.opt_out,
    plus_ones: plus,
    people,
    confidence: Math.max(0, Math.min(1, Number(p.confidence) || 0)),
    reason: String(p.reason ?? "").slice(0, 200),
    source: p.source,
  };
}

// ---------------------------------------------------------------------------
// State machine for one reply
// ---------------------------------------------------------------------------
export interface ApplyResult {
  guest: Guest;
  send: ("ack" | "clarify")[];
  note: string;
}

export function applyReply(g0: Guest, parsed: Parsed, nowIso: string): ApplyResult {
  const g: Guest = { ...g0, people: g0.people.map((p) => ({ ...p, allergies: [...p.allergies] })) };
  if (parsed.opt_out) {
    g.response = "declined";
    g.optedOut = true;
    g.plusOnes = 0;
    g.people = [];
    return { guest: g, send: [], note: "Opted out: declined, no more emails." };
  }
  if (parsed.intent === "attending") {
    g.response = "attending";
    g.plusOnes = parsed.plus_ones;
    g.people = parsed.people;
    if (!g.repliedAt) g.repliedAt = nowIso;
    return { guest: g, send: ["ack"], note: "Attending." };
  }
  if (parsed.intent === "declined") {
    g.response = "declined";
    g.plusOnes = 0;
    g.people = [];
    return { guest: g, send: [], note: "Declined." };
  }
  // unclear
  if (g.response === "attending" || g.response === "declined") {
    return { guest: g, send: [], note: `Unclear reply ignored; keeping earlier answer (${g.response}).` };
  }
  if (g.response === "none" && !g.clarifySent) {
    g.response = "unclear";
    return { guest: g, send: ["clarify"], note: "Unclear: sending one clarification." };
  }
  g.response = "unclear_final";
  return { guest: g, send: [], note: "Still unclear after clarification: treated as not attending." };
}

// ---------------------------------------------------------------------------
// Never-email guard (the ONE place that decides whether a guest may be emailed)
// ---------------------------------------------------------------------------
export function canEmailGuest(run: Pick<Run, "status" | "closeAt">, g: Guest, kind: EmailKind, nowMs: number): boolean {
  if (g.optedOut) return false;
  if (kind === "waitlist") return g.response === "attending";
  if (g.response === "declined") return false;
  const closed = run.status === "closed" || nowMs >= Date.parse(run.closeAt);
  if (closed) return false;
  switch (kind) {
    case "invite":
      return !g.invitedAt;
    case "reminder":
      return g.response === "none" && g.remindersSent < MAX_REMINDERS;
    case "clarify":
      return !g.clarifySent;
    case "ack":
      return g.response === "attending";
    default:
      return false; // host-only kinds are never sent to guests
  }
}

/** Which reminder number (1 or 2) is due now, or 0. Reminder n is due at invitedAt + n*gap, only before close. */
export function dueReminder(g: Guest, gapMinutes: number, closeAtMs: number, nowMs: number): number {
  if (g.response !== "none" || g.optedOut || !g.invitedAt) return 0;
  const n = g.remindersSent + 1;
  if (n > MAX_REMINDERS) return 0;
  const due = Date.parse(g.invitedAt) + n * gapMinutes * 60_000;
  if (due >= closeAtMs) return 0;
  if (nowMs < due || nowMs >= closeAtMs) return 0;
  return n;
}

// ---------------------------------------------------------------------------
// Seating at close
// ---------------------------------------------------------------------------
export const partySize = (g: Guest) => 1 + g.plusOnes;

export function computeSeating(guests: Guest[], capacity: number): Record<string, FinalEntry> {
  const out: Record<string, FinalEntry> = {};
  for (const g of guests) out[g.guest_id] = { status: baseStatus(g), seats: 0 };
  const candidates = guests
    .map((g, idx) => ({ g, idx }))
    .filter(({ g }) => g.response === "attending" && !g.optedOut)
    .sort((a, b) => {
      if (a.g.vip !== b.g.vip) return a.g.vip ? -1 : 1;
      const ta = a.g.repliedAt ? Date.parse(a.g.repliedAt) : Infinity;
      const tb = b.g.repliedAt ? Date.parse(b.g.repliedAt) : Infinity;
      if (ta !== tb) return ta - tb;
      return a.idx - b.idx;
    });
  let used = 0;
  for (const { g } of candidates) {
    const size = partySize(g);
    if (used + size <= capacity) {
      used += size;
      out[g.guest_id] = { status: "ATTENDING", seats: size };
    } else {
      out[g.guest_id] = { status: "WAITLISTED", seats: 0 }; // skip and continue
    }
  }
  return out;
}

function baseStatus(g: Guest): FinalStatus {
  if (g.optedOut) return "DECLINED";
  switch (g.response) {
    case "none":
      return "NO_REPLY";
    case "attending":
      return "WAITLISTED"; // overwritten when seated
    default:
      return "DECLINED"; // declined, unclear, unclear_final
  }
}

export function seatsUsed(final: Record<string, FinalEntry>): number {
  return Object.values(final).reduce((s, e) => s + (e.status === "ATTENDING" ? e.seats : 0), 0);
}

/** Host action after close. Returns an error string or the new final map. */
export function hostSeatAction(
  run: Pick<Run, "final" | "guests" | "event">,
  guestId: string,
  action: "cancel" | "promote",
): { ok: true; final: Record<string, FinalEntry> } | { ok: false; error: string } {
  if (!run.final) return { ok: false, error: "Run is not closed yet." };
  const g = run.guests.find((x) => x.guest_id === guestId);
  const cur = run.final[guestId];
  if (!g || !cur) return { ok: false, error: `Unknown guest_id "${guestId}".` };
  const final = { ...run.final };
  if (action === "cancel") {
    if (cur.status !== "ATTENDING") return { ok: false, error: `${guestId} is ${cur.status}, not ATTENDING.` };
    final[guestId] = { status: "DECLINED", seats: 0 };
    return { ok: true, final };
  }
  if (cur.status !== "WAITLISTED") return { ok: false, error: `${guestId} is ${cur.status}, not WAITLISTED.` };
  const size = partySize(g);
  const free = run.event.venue_capacity - seatsUsed(final);
  if (size > free) return { ok: false, error: `Party of ${size} does not fit (${free} seat(s) free).` };
  final[guestId] = { status: "ATTENDING", seats: size };
  return { ok: true, final };
}

/** Provisional status while a run is open (for the table/CSV). */
export function provisionalStatus(g: Guest): string {
  if (g.optedOut) return "DECLINED";
  return { none: "NO_REPLY", attending: "ATTENDING", declined: "DECLINED", unclear: "UNCLEAR", unclear_final: "DECLINED" }[g.response];
}
