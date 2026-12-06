export type Food = "vegetarian" | "non_vegetarian" | "vegan" | "jain" | "eggetarian";
export const FOOD_ORDER: Food[] = ["vegetarian", "non_vegetarian", "vegan", "jain", "eggetarian"];
export const FOOD_LABEL: Record<Food, string> = {
  vegetarian: "Vegetarian",
  non_vegetarian: "Non-vegetarian",
  vegan: "Vegan",
  jain: "Jain",
  eggetarian: "Eggetarian",
};

export interface Person {
  who: "guest" | "plus_one";
  food: Food | null;
  allergies: string[];
}

export type Intent = "attending" | "declined" | "unclear";
export type AiSource = "gemini" | "gemini_fallback" | "rules";

export interface Parsed {
  intent: Intent;
  opt_out: boolean;
  plus_ones: number;
  people: Person[];
  confidence: number;
  reason: string;
  source: AiSource;
}

export type ResponseState = "none" | "attending" | "declined" | "unclear" | "unclear_final";
export type FinalStatus = "ATTENDING" | "DECLINED" | "WAITLISTED" | "NO_REPLY";

export interface EventInfo {
  event_id: string;
  event_name: string;
  venue_capacity: number;
  host_email: string;
  reminder_gap_minutes: number;
  rsvp_window_minutes: number;
}

export interface GuestInput {
  guest_id: string;
  name: string;
  email: string;
  vip: boolean;
  row: number;
}

export interface ReplyRecord {
  at: string;
  text: string;
  parsed: Parsed | null;
  note?: string;
}

export interface Guest extends GuestInput {
  response: ResponseState;
  optedOut: boolean;
  plusOnes: number;
  people: Person[];
  repliedAt: string | null;
  invitedAt: string | null;
  /** invite attempts so far (an invite blocked by Gmail's rate limit stays queued and is retried by the tick) */
  inviteAttempts?: number;
  threadId: string | null;
  threadIds: string[];
  messageId: string | null;
  remindersSent: number;
  clarifySent: boolean;
  replies: ReplyRecord[];
  /** reply read only by the keyword parser and unclear: retried with the AI on later ticks */
  pending: { text: string; tries: number; at: string } | null;
}

export interface FinalEntry {
  status: FinalStatus;
  seats: number;
}

export type LogEntry =
  | { at: string; type: "email"; kind: EmailKind; to: string; subject: string; body: string; ok: boolean; error?: string; guest_id?: string }
  | { at: string; type: "reply"; guest_id: string; text: string; parsed: Parsed | null; note?: string }
  | { at: string; type: "info" | "error"; message: string };

export type EmailKind =
  | "invite"
  | "reminder"
  | "clarify"
  | "ack"
  | "waitlist"
  | "escalation"
  | "final"
  | "final_update"
  | "rejection";

export interface Run {
  id: string;
  event: EventInfo;
  createdAt: string;
  closeAt: string;
  closedAt: string | null;
  status: "open" | "closed";
  warnings: string[];
  guests: Guest[];
  log: LogEntry[];
  processedIds: string[];
  final: Record<string, FinalEntry> | null;
  report: string | null;
  finalSent: boolean;
}
