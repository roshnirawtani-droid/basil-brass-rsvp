import type { EmailKind, Guest, LogEntry, Run } from "./types";
import { sendEmail } from "./gmail";
import { canEmailGuest } from "./rules";
import { resolvePeople } from "./report";
import { FOOD_LABEL } from "./types";

export const SIGN_OFF = "Warm regards,\nBasil & Brass Events";
export const STOP_LINE = 'If you\'d prefer not to receive any more emails about this event, just reply "stop".';

export function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }) + " IST";
}

const guestBody = (lines: string[]) => [...lines, "", SIGN_OFF, "", STOP_LINE].join("\n");

const ASK = [
  "Just reply to this email and tell us, in your own words:",
  "1. Are you attending? (yes / no)",
  "2. Are you bringing anyone? If yes, how many people?",
  "3. Any dietary needs for you and your guests? (veg / non-veg / vegan / Jain / any allergies)",
];

export interface Mail { kind: EmailKind; subject: string; body: string }

export function inviteMail(run: Run, g: Guest): Mail {
  const e = run.event;
  return {
    kind: "invite",
    subject: `[${e.event_id}] You're invited: ${e.event_name} - please RSVP`,
    body: guestBody([`Hi ${g.name},`, "", `You're invited to ${e.event_name}.`, "", ...ASK, "", `Please reply by ${fmtTime(run.closeAt)}.`]),
  };
}

export function reminderMail(run: Run, g: Guest, n: number): Mail {
  const e = run.event;
  return {
    kind: "reminder",
    subject: `[${e.event_id}] Reminder ${n} of 2: please RSVP for ${e.event_name}`,
    body: guestBody([`Hi ${g.name},`, "", `We haven't heard back from you yet about ${e.event_name}.`, "", ...ASK, "", `RSVPs close at ${fmtTime(run.closeAt)}.`]),
  };
}

export function clarifyMail(run: Run, g: Guest): Mail {
  const e = run.event;
  return {
    kind: "clarify",
    subject: `[${e.event_id}] Quick check: are you attending ${e.event_name}?`,
    body: guestBody([
      `Hi ${g.name},`,
      "",
      "Thanks for your reply. We weren't quite sure of your answer, so could you confirm:",
      "1. A clear YES or NO: are you attending?",
      "2. How many people in total (including you)?",
      "3. Dietary needs for each person (veg / non-veg / vegan / Jain / allergies)?",
      "",
      `If we don't get a clear answer by ${fmtTime(run.closeAt)}, we'll mark you as not attending.`,
    ]),
  };
}

export function ackMail(run: Run, g: Guest): Mail {
  const e = run.event;
  const people = resolvePeople(g);
  const lines = people.map((p, i) => {
    const who = i === 0 ? "You" : `Guest ${i}`;
    const food = p.defaulted ? "Vegetarian (no preference given, so we've assumed vegetarian)" : FOOD_LABEL[p.food];
    const al = p.allergies.length ? `; allergies: ${p.allergies.join(", ")}` : "";
    return `- ${who}: ${food}${al}`;
  });
  return {
    kind: "ack",
    subject: `[${e.event_id}] Got it: your RSVP for ${e.event_name}`,
    body: guestBody([
      `Hi ${g.name},`,
      "",
      "Thank you! Here is what we understood:",
      `- Attending: yes`,
      `- Party size: ${1 + g.plusOnes} (you${g.plusOnes ? ` + ${g.plusOnes} guest${g.plusOnes > 1 ? "s" : ""}` : ""})`,
      ...lines,
      "",
      `Seats are confirmed when RSVPs close at ${fmtTime(run.closeAt)}. If anything changes, just reply to this email.`,
    ]),
  };
}

export function waitlistMail(run: Run, g: Guest): Mail {
  const e = run.event;
  return {
    kind: "waitlist",
    subject: `[${e.event_id}] You're on the waitlist for ${e.event_name}`,
    body: guestBody([
      `Hi ${g.name},`,
      "",
      `Thank you for your RSVP. ${e.event_name} is now at full capacity, so you are on the waitlist.`,
      "This means you do NOT have a confirmed seat right now. If a seat opens up for your party, we will email you.",
    ]),
  };
}

export function escalationMail(run: Run, g: Guest): Mail {
  const e = run.event;
  return {
    kind: "escalation",
    subject: `[${e.event_id}] ESCALATION [${g.guest_id}]`,
    body: [
      `VIP guest ${g.guest_id} (${g.name}, ${g.email}) did not reply before RSVPs closed for ${e.event_name}.`,
      `They received the invite and ${g.remindersSent} reminder(s).`,
      "They are NOT counted in the final headcount. Please contact them directly if needed.",
      "",
      SIGN_OFF,
    ].join("\n"),
  };
}

export function finalMail(run: Run, report: string, update = false): Mail {
  return {
    kind: update ? "final_update" : "final",
    subject: `[${run.event.event_id}] ${update ? "Updated headcount" : "Final headcount"}`,
    body: report,
  };
}

export function rejectionMail(eventId: string | null, errors: string[]): Mail {
  return {
    kind: "rejection",
    subject: `[${eventId || "UNKNOWN"}] Upload rejected: please fix your guest list`,
    body: [
      "Your guest list upload was rejected. No guest emails were sent.",
      "",
      "Please fix the following and upload again:",
      ...errors.map((e) => `- ${e}`),
      "",
      SIGN_OFF,
    ].join("\n"),
  };
}

// ---------------------------------------------------------------------------
// Sending (logs every attempt; never throws)
// ---------------------------------------------------------------------------
const now = () => new Date().toISOString();
const clip = (s: string) => (s.length > 2500 ? s.slice(0, 2500) + "…" : s);

// Gmail allows ~250 quota units/second per user and a send costs 100, so keep to ~2 sends/second.
const SEND_GAP_MS = 450;
let nextSlot = 0;
async function pace(): Promise<void> {
  const nowMs = Date.now();
  const at = Math.max(nowMs, nextSlot);
  nextSlot = at + SEND_GAP_MS;
  if (at > nowMs) await new Promise((r) => setTimeout(r, at - nowMs));
}

/** Paced send with up to 2 retries when Gmail says "slow down". */
async function pacedSend(input: Parameters<typeof sendEmail>[0], opts: Parameters<typeof sendEmail>[1] = {}) {
  await pace();
  let res = await sendEmail(input, opts);
  for (let i = 1; i <= 2 && !res.ok && res.rateLimited; i++) {
    await new Promise((r) => setTimeout(r, 1500 * i));
    await pace();
    res = await sendEmail(input, opts);
  }
  return res;
}

export type SendOutcome = "sent" | "failed" | "rate_limited" | "blocked";

export async function emailGuestOutcome(run: Run, g: Guest, mail: Mail, opts: { wantMessageId?: boolean } = {}): Promise<SendOutcome> {
  if (!canEmailGuest(run, g, mail.kind, Date.now())) {
    run.log.push({ at: now(), type: "info", message: `Blocked ${mail.kind} to ${g.guest_id} by canEmailGuest()` });
    return "blocked";
  }
  const res = await pacedSend(
    { to: g.email, subject: mail.subject, body: mail.body, threadId: g.threadId, inReplyTo: g.messageId },
    opts,
  );
  const entry: LogEntry = { at: now(), type: "email", kind: mail.kind, to: g.email, subject: mail.subject, body: clip(mail.body), ok: res.ok, guest_id: g.guest_id };
  if (!res.ok) entry.error = res.rateLimited ? `RATE LIMITED (will retry on the next tick): ${res.error}` : `FAILED: ${res.error}`;
  run.log.push(entry);
  if (res.ok) {
    if (res.threadId) {
      if (!g.threadId) g.threadId = res.threadId;
      if (!g.threadIds.includes(res.threadId)) g.threadIds.push(res.threadId);
    }
    if (res.messageId && !g.messageId) g.messageId = res.messageId;
  }
  return res.ok ? "sent" : res.rateLimited ? "rate_limited" : "failed";
}

export async function emailGuest(run: Run, g: Guest, mail: Mail, opts: { wantMessageId?: boolean } = {}): Promise<boolean> {
  return (await emailGuestOutcome(run, g, mail, opts)) === "sent";
}

export async function emailHost(run: Run | null, to: string, mail: Mail): Promise<boolean> {
  const res = await pacedSend({ to, subject: mail.subject, body: mail.body });
  if (run) {
    const entry: LogEntry = { at: now(), type: "email", kind: mail.kind, to, subject: mail.subject, body: clip(mail.body), ok: res.ok };
    if (!res.ok) entry.error = `FAILED: ${res.error}`;
    run.log.push(entry);
  }
  return res.ok;
}

/** Run async jobs with a concurrency limit (batches of `size`). */
export async function inBatches<T>(items: T[], size: number, fn: (t: T) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(fn));
  }
}

// ---------------------------------------------------------------------------
// Reply text cleanup: strip quoted history and signatures
// ---------------------------------------------------------------------------
export function stripQuoted(text: string): string {
  const lines = (text ?? "").replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const t = l.trim();
    if (/^>/.test(t)) break;
    if (/^On .{0,200}wrote:\s*$/i.test(t)) break;
    if (/^On .{0,200}$/i.test(t) && /wrote:\s*$/i.test((lines[i + 1] ?? "").trim())) break;
    if (/^-{2,}\s*(Original|Forwarded) Message\s*-{2,}/i.test(t)) break;
    if (/^_{5,}$/.test(t)) break;
    if (/^From:\s.+/i.test(t) && out.length > 0) break;
    if (/^(--|__)\s*$/.test(l)) break; // signature delimiter
    if (/^Sent from my /i.test(t)) break;
    if (/^Get Outlook for /i.test(t)) break;
    out.push(l);
  }
  return out.join("\n").trim();
}
