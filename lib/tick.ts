/**
 * Orchestration: run creation, inbox polling, timers (reminders / AI retries), close.
 * All decisions are delegated to lib/rules.ts; the AI only reads (lib/ai.ts).
 */
import type { EventInfo, Guest, GuestInput, Parsed, Run } from "./types";
import { applyReply, computeSeating, dueReminder, MAX_AI_TRIES } from "./rules";
import { classifyReply, keywordParse } from "./ai";
import { sanitizeParsed } from "./rules";
import { buildReport } from "./report";
import {
  ackMail, clarifyMail, emailGuest, emailGuestOutcome, emailHost, escalationMail, finalMail, inBatches, inviteMail, reminderMail, stripQuoted, waitlistMail,
} from "./emails";
import { getMessage, gmailMissing, listInboxIds, type InboxMessage } from "./gmail";
import { getRun, listRuns, lockRun, markSeen, saveRun, seenFilter, setMeta, unlockRun } from "./store";

const iso = (ms = Date.now()) => new Date(ms).toISOString();

export function newRunId(eventId: string): string {
  const safe = eventId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "EV";
  return `${safe}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function createRun(event: EventInfo, guests: GuestInput[], warnings: string[], nowMs = Date.now()): Run {
  return {
    id: newRunId(event.event_id),
    event,
    createdAt: iso(nowMs),
    closeAt: iso(nowMs + event.rsvp_window_minutes * 60_000),
    closedAt: null,
    status: "open",
    warnings,
    guests: guests.map<Guest>((g) => ({
      ...g,
      response: "none",
      optedOut: false,
      plusOnes: 0,
      people: [],
      repliedAt: null,
      invitedAt: null,
      threadId: null,
      threadIds: [],
      messageId: null,
      remindersSent: 0,
      clarifySent: false,
      replies: [],
      pending: null,
    })),
    log: [{ at: iso(nowMs), type: "info", message: `Run created for ${event.event_id} with ${guests.length} guest(s); closes ${iso(nowMs + event.rsvp_window_minutes * 60_000)}` }],
    processedIds: [],
    final: null,
    report: null,
    finalSent: false,
  };
}

export const MAX_INVITE_ATTEMPTS = 3;

/** Guests whose invite has not gone out yet (rate-limited or a temporary failure) and may still be retried. */
export const inviteQueued = (g: Guest) => !g.invitedAt && (g.inviteAttempts ?? 0) < MAX_INVITE_ATTEMPTS;

/**
 * Sends queued invites, paced to Gmail's per-user rate limit, until `deadlineMs`.
 * Whatever is left stays queued and the next tick sends it, so a big list never loses guests.
 */
export async function sendInvites(run: Run, deadlineMs = Date.now() + 45_000): Promise<{ sent: number; failed: number; queued: number }> {
  let sent = 0;
  let failed = 0;
  const todo = run.guests.filter(inviteQueued);
  await inBatches(todo, 3, async (g) => {
    if (Date.now() > deadlineMs || run.status !== "open") return;
    const r = await emailGuestOutcome(run, g, inviteMail(run, g), { wantMessageId: true });
    if (r === "sent") {
      g.invitedAt = iso();
      sent++;
      return;
    }
    if (r === "rate_limited") return; // not counted as an attempt; retried by the next tick
    g.inviteAttempts = (g.inviteAttempts ?? 0) + 1;
    if (r === "failed" && !inviteQueued(g)) failed++;
  });
  const queued = run.guests.filter(inviteQueued).length;
  return { sent, failed: run.guests.filter((g) => !g.invitedAt && !inviteQueued(g)).length, queued };
}

// ---------------------------------------------------------------------------
// Replies
// ---------------------------------------------------------------------------
export interface ReplyOutcome {
  parsed: Parsed | null;
  note: string;
  ai_errors?: string[];
}

function isClosed(run: Run, nowMs = Date.now()) {
  return run.status === "closed" || nowMs >= Date.parse(run.closeAt);
}

async function applyParsed(run: Run, g: Guest, parsed: Parsed, text: string): Promise<string> {
  const at = iso();
  const res = applyReply(g, parsed, at);
  Object.assign(g, res.guest);
  g.pending = null;
  g.replies.push({ at, text, parsed, note: res.note });
  run.log.push({ at, type: "reply", guest_id: g.guest_id, text, parsed, note: res.note });
  for (const kind of res.send) {
    if (kind === "ack") await emailGuest(run, g, ackMail(run, g));
    if (kind === "clarify") {
      await emailGuest(run, g, clarifyMail(run, g));
      g.clarifySent = true; // once only, even if the send failed
    }
  }
  return res.note;
}

/** Same path for real emails and the demo simulator. */
export async function handleReply(run: Run, g: Guest, rawText: string): Promise<ReplyOutcome> {
  const at = iso();
  const text = stripQuoted(rawText);
  if (isClosed(run)) {
    const note = "Reply after close: ignored";
    g.replies.push({ at, text, parsed: null, note });
    run.log.push({ at, type: "reply", guest_id: g.guest_id, text, parsed: null, note });
    return { parsed: null, note };
  }
  if (g.optedOut) {
    const note = "Guest opted out earlier: reply ignored, no emails";
    g.replies.push({ at, text, parsed: null, note });
    run.log.push({ at, type: "reply", guest_id: g.guest_id, text, parsed: null, note });
    return { parsed: null, note };
  }
  const { parsed, errors } = await classifyReply(text);
  if (errors.length) run.log.push({ at, type: "error", message: `AI for ${g.guest_id}: ${errors.join(" | ")}` });
  if (parsed.source === "rules" && parsed.intent === "unclear" && !parsed.opt_out && text.trim() && MAX_AI_TRIES > 1) {
    g.pending = { text, tries: 1, at };
    const note = "Read by backup parser as unclear; AI will retry on the next ticks before clarifying";
    g.replies.push({ at, text, parsed, note });
    run.log.push({ at, type: "reply", guest_id: g.guest_id, text, parsed, note });
    return { parsed, note, ai_errors: errors };
  }
  const note = await applyParsed(run, g, parsed, text);
  return { parsed, note, ai_errors: errors.length ? errors : undefined };
}

// ---------------------------------------------------------------------------
// Timers
// ---------------------------------------------------------------------------
export async function processTimers(run: Run, nowMs = Date.now()): Promise<void> {
  if (run.status === "closed") return;
  if (nowMs >= Date.parse(run.closeAt)) {
    await closeRun(run);
    return;
  }
  // AI retries for replies only the keyword parser could read
  for (const g of run.guests) {
    if (!g.pending) continue;
    g.pending.tries++;
    const { parsed, errors } = await classifyReply(g.pending.text);
    if (parsed.source !== "rules" || g.pending.tries >= MAX_AI_TRIES) {
      if (errors.length) run.log.push({ at: iso(), type: "error", message: `AI retry for ${g.guest_id}: ${errors.join(" | ")}` });
      await applyParsed(run, g, parsed, g.pending.text);
    }
  }
  // invites still queued (big lists / Gmail rate limit)
  const deadline = Date.now() + 35_000;
  if (run.guests.some(inviteQueued)) {
    const r = await sendInvites(run, deadline);
    if (r.sent) run.log.push({ at: iso(), type: "info", message: `Queued invites: ${r.sent} sent, ${r.queued} still queued` });
  }
  // reminders
  const gap = run.event.reminder_gap_minutes;
  const closeMs = Date.parse(run.closeAt);
  const due = run.guests.map((g) => [g, dueReminder(g, gap, closeMs, Date.now())] as const).filter(([, n]) => n > 0);
  await inBatches(due, 3, async ([g, n]) => {
    if (Date.now() > deadline + 10_000) return; // the rest go out on the next tick
    const r = await emailGuestOutcome(run, g, reminderMail(run, g, n));
    if (r !== "rate_limited") g.remindersSent = n; // counted per attempt so a failing address is never retried endlessly
  });
}

// ---------------------------------------------------------------------------
// Close (exactly once)
// ---------------------------------------------------------------------------
export async function closeRun(run: Run, reason = "RSVP window ended"): Promise<boolean> {
  if (run.status === "closed") return false;
  run.status = "closed";
  run.closedAt = iso();
  run.log.push({ at: run.closedAt, type: "info", message: `Closing run: ${reason}` });
  await saveRun(run); // persisted before any close email goes out

  // unresolved backup-parser replies are unclear -> resolved without emails
  for (const g of run.guests) {
    if (!g.pending) continue;
    const parsed = sanitizeParsed(keywordParse(g.pending.text));
    const res = applyReply(g, parsed, iso());
    Object.assign(g, res.guest);
    g.pending = null;
  }

  const final = computeSeating(run.guests, run.event.venue_capacity);
  run.final = final;
  run.report = buildReport(run.guests, final);

  // 1. escalations (VIPs with no reply)
  for (const g of run.guests) {
    if (g.vip && g.response === "none" && !g.optedOut) await emailHost(run, run.event.host_email, escalationMail(run, g));
  }
  // 2. waitlist emails
  const wait = run.guests.filter((g) => final[g.guest_id]?.status === "WAITLISTED");
  await inBatches(wait, 10, (g) => emailGuest(run, g, waitlistMail(run, g)));
  // 3. final headcount (exactly once)
  if (!run.finalSent) {
    run.finalSent = true;
    await emailHost(run, run.event.host_email, finalMail(run, run.report));
  }
  return true;
}

// ---------------------------------------------------------------------------
// Inbox matching
// ---------------------------------------------------------------------------
export function matchMessage(msg: Pick<InboxMessage, "threadId" | "from" | "subject">, runs: Run[]): { runId: string; guestId: string } | null {
  // (a) by thread id (runs are newest first)
  for (const r of runs) {
    const g = r.guests.find((x) => x.threadIds.includes(msg.threadId));
    if (g) return { runId: r.id, guestId: g.guest_id };
  }
  // (b) by sender + [event_id] in the subject; prefer the newest open run
  const subj = msg.subject.toLowerCase();
  const byPref = [...runs.filter((r) => r.status === "open"), ...runs.filter((r) => r.status !== "open")];
  for (const r of byPref) {
    if (!subj.includes(`[${r.event.event_id.toLowerCase()}]`)) continue;
    const g = r.guests.find((x) => x.email === msg.from);
    if (g) return { runId: r.id, guestId: g.guest_id };
  }
  return null;
}

export interface TickSummary {
  ok: boolean;
  runs_checked: number;
  messages_seen: number;
  replies_processed: number;
  unmatched: number;
  closed: string[];
  skipped_locked: string[];
  errors: string[];
}

export async function tick(opts: { runId?: string; trigger?: "cron" | "page" } = {}): Promise<TickSummary> {
  const out: TickSummary = { ok: true, runs_checked: 0, messages_seen: 0, replies_processed: 0, unmatched: 0, closed: [], skipped_locked: [], errors: [] };
  const nowMs = Date.now();
  const all = await listRuns(100);
  const recent = all.filter((r) => r.status === "open" || (r.closedAt && nowMs - Date.parse(r.closedAt) < 2 * 86_400_000));

  // 1. read the inbox once
  const byRun = new Map<string, { msg: InboxMessage; guestId: string }[]>();
  const unmatchedIds: string[] = [];
  let inboxOk = false;
  if (gmailMissing().length === 0) {
    try {
      // the inbox is read on every tick (even with no open run) so Gmail access is proven continuously
      const ids = recent.length ? await listInboxIds(50) : (await listInboxIds(1), []);
      inboxOk = true;
      const fresh = await seenFilter(ids.map((m) => m.id));
      out.messages_seen = fresh.length;
      for (const id of fresh) {
        try {
          const msg = await getMessage(id);
          const m = matchMessage(msg, recent);
          if (!m) {
            console.log(`[tick] unmatched message ${id} from ${msg.from}: "${msg.subject}" ignored`);
            unmatchedIds.push(id);
            continue;
          }
          const list = byRun.get(m.runId) ?? [];
          list.push({ msg, guestId: m.guestId });
          byRun.set(m.runId, list);
        } catch (e) {
          out.errors.push(`read ${id}: ${(e as Error).message}`);
        }
      }
      out.unmatched = unmatchedIds.length;
      await markSeen(unmatchedIds);
    } catch (e) {
      out.errors.push(`inbox: ${(e as Error).message}`);
    }
  } else {
    out.errors.push(`Gmail not configured (missing ${gmailMissing().join(", ")}): inbox not read`);
  }

  // 2. per run, under a lock
  const targets = recent.filter((r) => (opts.runId ? r.id === opts.runId || byRun.has(r.id) : true)).filter((r) => r.status === "open" || byRun.has(r.id));
  for (const snap of targets) {
    if (!(await lockRun(snap.id))) {
      out.skipped_locked.push(snap.id);
      continue;
    }
    try {
      const run = await getRun(snap.id);
      if (!run) continue;
      out.runs_checked++;
      const msgs = (byRun.get(run.id) ?? []).sort((a, b) => Date.parse(a.msg.date || "0") - Date.parse(b.msg.date || "0"));
      const done: string[] = [];
      for (const { msg, guestId } of msgs) {
        if (run.processedIds.includes(msg.id)) {
          done.push(msg.id);
          continue;
        }
        const g = run.guests.find((x) => x.guest_id === guestId);
        if (!g) continue;
        if (msg.automated) {
          // a bounce or out-of-office in the guest's thread is not an RSVP
          const what = msg.automated === "bounce" ? `Email to ${g.guest_id} bounced (delivery failed)` : `Automatic reply from ${g.guest_id} (e.g. out of office) ignored`;
          run.log.push({ at: iso(), type: msg.automated === "bounce" ? "error" : "info", message: `${what}: "${msg.subject.slice(0, 120)}"` });
          run.processedIds.push(msg.id);
          done.push(msg.id);
          continue;
        }
        if (!g.threadIds.includes(msg.threadId)) g.threadIds.push(msg.threadId);
        await handleReply(run, g, msg.text);
        run.processedIds.push(msg.id);
        done.push(msg.id);
        out.replies_processed++;
      }
      const wasOpen = run.status === "open";
      await processTimers(run);
      if (wasOpen && run.status === "closed") out.closed.push(run.id);
      await saveRun(run);
      await markSeen(done);
    } catch (e) {
      out.errors.push(`${snap.id}: ${(e as Error).message}`);
    } finally {
      await unlockRun(snap.id).catch(() => {});
    }
  }
  out.ok = out.errors.length === 0;
  const at = iso();
  await setMeta("last_tick", { at, trigger: opts.trigger ?? "cron", inbox_ok: inboxOk, ...out }).catch(() => {});
  if (inboxOk) await setMeta("last_inbox_ok", { at }).catch(() => {});
  if (opts.trigger !== "page") await setMeta("last_cron_tick", { at }).catch(() => {});
  return out;
}
