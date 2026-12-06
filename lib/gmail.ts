import { google, type gmail_v1 } from "googleapis";

export const GMAIL_ENV = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "GOOGLE_REFRESH_TOKEN", "GMAIL_SENDER"] as const;

export function gmailMissing(): string[] {
  return GMAIL_ENV.filter((k) => !process.env[k]);
}

let cached: gmail_v1.Gmail | null = null;
function api(): gmail_v1.Gmail {
  const missing = gmailMissing();
  if (missing.length) throw new Error(`Gmail not configured: missing ${missing.join(", ")}`);
  if (!cached) {
    const auth = new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET);
    auth.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
    cached = google.gmail({ version: "v1", auth });
  }
  return cached;
}

/** Checks the refresh token works (used by /api/health). */
export async function gmailOk(): Promise<{ ok: boolean; account?: string; error?: string }> {
  try {
    const r = await api().users.getProfile({ userId: "me" });
    return { ok: !!r.data.emailAddress, account: r.data.emailAddress?.toLowerCase() };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

function encodeHeader(s: string): string {
  return /^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`;
}

function b64url(s: string | Buffer): string {
  return Buffer.from(s).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export interface SendInput {
  to: string;
  subject: string;
  body: string;
  threadId?: string | null;
  inReplyTo?: string | null;
}

export interface SendResult {
  ok: boolean;
  id?: string;
  threadId?: string;
  messageId?: string;
  error?: string;
  /** Gmail said "slow down" (per-user rate limit / quota): safe to retry later */
  rateLimited?: boolean;
}

export async function sendEmail(m: SendInput, opts: { wantMessageId?: boolean } = {}): Promise<SendResult> {
  try {
    const g = api();
    const from = process.env.GMAIL_SENDER!;
    const headers = [
      `From: ${encodeHeader("Basil & Brass Events")} <${from}>`,
      `To: ${m.to}`,
      `Subject: ${encodeHeader(m.subject)}`,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
    ];
    if (m.inReplyTo) headers.push(`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`);
    const raw = headers.join("\r\n") + "\r\n\r\n" + Buffer.from(m.body, "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n");
    const res = await g.users.messages.send({
      userId: "me",
      requestBody: { raw: b64url(raw), ...(m.threadId ? { threadId: m.threadId } : {}) },
    });
    const out: SendResult = { ok: true, id: res.data.id ?? undefined, threadId: res.data.threadId ?? undefined };
    if (opts.wantMessageId && res.data.id) {
      try {
        const meta = await g.users.messages.get({ userId: "me", id: res.data.id, format: "metadata", metadataHeaders: ["Message-ID"] });
        out.messageId = meta.data.payload?.headers?.find((h) => h.name?.toLowerCase() === "message-id")?.value ?? undefined;
      } catch {
        /* threading still works through threadId */
      }
    }
    return out;
  } catch (e) {
    const err = e as { message?: string; code?: number | string; status?: number; response?: { status?: number; data?: { error?: { message?: string } } } };
    const msg = (err.response?.data?.error?.message || err.message || "send failed").slice(0, 300);
    const status = Number(err.response?.status ?? err.status ?? err.code);
    const rateLimited = status === 429 || /quota exceeded|rate ?limit|too many (concurrent )?requests|try again later/i.test(msg);
    return { ok: false, error: msg, rateLimited };
  }
}

export interface InboxMessage {
  id: string;
  threadId: string;
  from: string; // lower-cased address
  subject: string;
  text: string;
  date: string;
  /** set when the message is a bounce or an auto-reply, never a guest's own answer */
  automated?: "bounce" | "auto_reply" | null;
}

export const INBOX_QUERY = "in:inbox -from:me newer_than:2d";

export async function listInboxIds(max = 50): Promise<{ id: string; threadId: string }[]> {
  const r = await api().users.messages.list({ userId: "me", q: INBOX_QUERY, maxResults: max });
  return (r.data.messages ?? []).map((m) => ({ id: m.id!, threadId: m.threadId! }));
}

function decode(data?: string | null): string {
  if (!data) return "";
  return Buffer.from(data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
}

function findPart(p: gmail_v1.Schema$MessagePart | undefined, mime: string): string | null {
  if (!p) return null;
  if (p.mimeType === mime && p.body?.data) return decode(p.body.data);
  for (const c of p.parts ?? []) {
    const r = findPart(c, mime);
    if (r) return r;
  }
  return null;
}

function htmlToText(h: string): string {
  return h
    .replace(/<blockquote[\s\S]*?<\/blockquote>/gi, "\n")
    .replace(/<div class="gmail_quote[\s\S]*$/i, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"');
}

export async function getMessage(id: string): Promise<InboxMessage> {
  const r = await api().users.messages.get({ userId: "me", id, format: "full" });
  const hs = r.data.payload?.headers ?? [];
  const h = (n: string) => hs.find((x) => x.name?.toLowerCase() === n)?.value ?? "";
  const fromRaw = h("from");
  const addr = (fromRaw.match(/<([^>]+)>/)?.[1] ?? fromRaw).trim().toLowerCase();
  const text = findPart(r.data.payload, "text/plain") ?? htmlToText(findPart(r.data.payload, "text/html") ?? r.data.snippet ?? "");
  const automated = detectAutomated({
    from: addr,
    subject: h("subject"),
    contentType: r.data.payload?.mimeType ?? h("content-type"),
    autoSubmitted: h("auto-submitted"),
    precedence: h("precedence"),
    failedRecipients: h("x-failed-recipients"),
    autoReply: h("x-autoreply") || h("x-autorespond") || h("x-auto-response-suppress"),
  });
  return { id, threadId: r.data.threadId ?? "", from: addr, subject: h("subject"), text, date: h("date"), automated };
}

/** Bounces and auto-replies (out of office etc.) must never be read as a guest's RSVP. */
export function detectAutomated(m: {
  from: string; subject: string; contentType?: string; autoSubmitted?: string; precedence?: string; failedRecipients?: string; autoReply?: string;
}): "bounce" | "auto_reply" | null {
  const from = m.from.toLowerCase();
  const subj = m.subject.toLowerCase();
  if (/^(mailer-daemon|postmaster)@/.test(from) || m.failedRecipients || /multipart\/report/i.test(m.contentType ?? "")
    || /delivery status notification|undeliverable|delivery (has )?failed|mail delivery failed|returned mail|address not found/.test(subj)) return "bounce";
  if ((m.autoSubmitted && m.autoSubmitted.toLowerCase() !== "no") || /^(auto_reply|bulk|junk)$/i.test((m.precedence ?? "").trim()) || m.autoReply
    || /^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|autoreply)\b/.test(subj)) return "auto_reply";
  return null;
}
