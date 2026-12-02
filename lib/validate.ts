import type { EventInfo, GuestInput } from "./types";
import type { Workbook } from "./excel";

export const EMAIL_RE = /^[^\s@<>(),;:"\[\]]+@[^\s@<>(),;:"\[\]]+\.[a-z]{2,}$/i;
export const isEmail = (s: string) => EMAIL_RE.test(s.trim());

export interface ValidationResult {
  errors: string[];
  warnings: string[];
  event: EventInfo | null;
  guests: GuestInput[];
  /** a usable host email + event id, even when the upload is rejected */
  hostEmail: string | null;
  eventId: string | null;
}

const GUEST_COLS = ["guest_id", "name", "email", "vip"];
const EVENT_COLS = [
  "event_id",
  "event_name",
  "venue_capacity",
  "host_email",
  "reminder_gap_minutes",
  "rsvp_window_minutes",
];

const VIP_TRUE = new Set(["yes", "y", "true", "1"]);
const VIP_FALSE = new Set(["no", "n", "false", "0"]);

function num(s: string): number {
  const t = s.replace(/,/g, "").trim();
  if (t === "") return NaN;
  return Number(t);
}

export function validateWorkbook(wb: Workbook): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const guests: GuestInput[] = [];
  let event: EventInfo | null = null;
  let hostEmail: string | null = null;
  let eventId: string | null = null;

  // ---------- Event sheet (parsed first so the host can be told about errors) ----------
  const ev = wb.sheets["event"];
  if (!ev) {
    errors.push('Sheet "Event" is missing.');
  } else {
    const missing = EVENT_COLS.filter((c) => !ev.headers.includes(c));
    if (missing.length) errors.push(`Event sheet: required column(s) missing: ${missing.join(", ")}.`);
    if (ev.rows.length === 0) {
      errors.push("Event sheet: no event row found.");
    } else {
      if (ev.rows.length > 1) warnings.push(`Event sheet has ${ev.rows.length} rows; only the first one (row ${ev.rows[0].rowNum}) is used.`);
      const { rowNum, values: v } = ev.rows[0];
      const at = `Event row ${rowNum}`;
      const id = (v.event_id ?? "").trim();
      if (id) eventId = id;
      else if (!missing.includes("event_id")) errors.push(`${at}: event_id is missing.`);
      const name = (v.event_name ?? "").trim();
      const host = (v.host_email ?? "").trim().toLowerCase();
      if (!missing.includes("host_email")) {
        if (!host) errors.push(`${at}: host_email is missing.`);
        else if (!isEmail(host)) errors.push(`${at}: host_email "${host}" is not a valid email.`);
        else hostEmail = host;
      }
      const capRaw = (v.venue_capacity ?? "").trim();
      const cap = num(capRaw);
      if (!missing.includes("venue_capacity") && !(Number.isInteger(cap) && cap > 0))
        errors.push(`${at}: venue_capacity "${capRaw}" must be a positive whole number.`);
      const gapRaw = (v.reminder_gap_minutes ?? "").trim();
      const gap = num(gapRaw);
      if (!missing.includes("reminder_gap_minutes") && !(Number.isFinite(gap) && gap > 0))
        errors.push(`${at}: reminder_gap_minutes "${gapRaw}" must be a positive number.`);
      const winRaw = (v.rsvp_window_minutes ?? "").trim();
      const win = num(winRaw);
      if (!missing.includes("rsvp_window_minutes") && !(Number.isFinite(win) && win > 0))
        errors.push(`${at}: rsvp_window_minutes "${winRaw}" must be a positive number.`);
      if (Number.isFinite(gap) && gap > 0 && Number.isFinite(win) && win > 0) {
        if (gap >= win) warnings.push(`reminder_gap_minutes (${gap}) >= rsvp_window_minutes (${win}): no reminders will be sent.`);
        if (win > 120) warnings.push(`rsvp_window_minutes is ${win} (more than 120 minutes).`);
      }
      if (id && !missing.length && Number.isInteger(cap) && cap > 0 && gap > 0 && win > 0 && hostEmail) {
        event = {
          event_id: id,
          event_name: name || id,
          venue_capacity: cap,
          host_email: hostEmail,
          reminder_gap_minutes: gap,
          rsvp_window_minutes: win,
        };
      }
    }
  }

  // ---------- Guests sheet ----------
  const gs = wb.sheets["guests"];
  if (!gs) {
    errors.push('Sheet "Guests" is missing.');
  } else {
    const missing = GUEST_COLS.filter((c) => !gs.headers.includes(c));
    if (missing.length) {
      errors.push(`Guests sheet: required column(s) missing: ${missing.join(", ")}.`);
    } else if (gs.rows.length === 0) {
      errors.push("Guests sheet: the guest list is empty.");
    } else {
      const ids = new Map<string, number>();
      const emails = new Map<string, number>();
      for (const { rowNum, values: v } of gs.rows) {
        const gid = (v.guest_id ?? "").trim();
        const name = (v.name ?? "").trim();
        const email = (v.email ?? "").trim().toLowerCase();
        const vipRaw = (v.vip ?? "").trim().toLowerCase();
        const at = `Guests row ${rowNum}${gid ? ` (${gid})` : ""}`;
        let ok = true;
        if (!gid) { errors.push(`${at}: guest_id is missing.`); ok = false; }
        if (!name) { errors.push(`${at}: name is missing.`); ok = false; }
        if (!email) { errors.push(`${at}: email is missing.`); ok = false; }
        else if (!isEmail(email)) { errors.push(`${at}: "${email}" is not a valid email.`); ok = false; }
        if (gid) {
          const key = gid.toLowerCase();
          if (ids.has(key)) { errors.push(`${at}: duplicate guest_id "${gid}" (also on row ${ids.get(key)}).`); ok = false; }
          else ids.set(key, rowNum);
        }
        if (email && isEmail(email)) {
          if (emails.has(email)) { errors.push(`${at}: duplicate email "${email}" (also on row ${emails.get(email)}).`); ok = false; }
          else emails.set(email, rowNum);
        }
        let vip = false;
        if (VIP_TRUE.has(vipRaw)) vip = true;
        else if (vipRaw === "") warnings.push(`${at}: VIP is blank; treated as not VIP.`);
        else if (!VIP_FALSE.has(vipRaw)) warnings.push(`${at}: VIP value "${v.vip}" not recognised; treated as not VIP.`);
        if (ok) guests.push({ guest_id: gid, name, email, vip, row: rowNum });
      }
    }
  }

  return { errors, warnings, event: errors.length ? null : event, guests: errors.length ? [] : guests, hostEmail, eventId };
}
