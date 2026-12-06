# Basil & Brass RSVP Agent

Upload one Excel guest list per event. The app emails every guest, chases guests who haven't replied, reads replies written in plain language (English, Hindi, Marathi, Hinglish), applies the seating rules and emails the host one **Final headcount** when the RSVP window closes.

It talks **only to guests and the host. It never contacts the caterer.** The host reviews the final email and forwards it to the caterer. That forward is the human review step.

> **Core principle: AI reads, code decides.** Gemini only turns a reply into structured JSON. Plain, unit-tested TypeScript (`lib/rules.ts`) makes every decision.

## Architecture

```
Trigger ──► Input ──► Context ──► Processing ──► AI ──► Output
```

| Stage | What | Where |
|---|---|---|
| **Trigger** | `POST /api/upload` (host uploads the .xlsx); `GET /api/tick` every minute from cron-job.org, every 30 s from the open dashboard, and when a run is opened | `app/api/upload`, `app/api/tick` |
| **Input** | Excel parsing (SheetJS) + validation (row-numbered errors, warnings); Gmail inbox polling (`in:inbox -from:me newer_than:2d`) | `lib/excel.ts`, `lib/validate.ts`, `lib/gmail.ts` |
| **Context** | One JSON document per run in Neon Postgres (guests, states, threads, log), plus row locks so overlapping ticks can't double-send | `lib/store.ts` |
| **Processing** | Match reply → guest (thread id, then sender + `[event_id]`), strip quoted history/signatures, reminder schedule, close-once, seating | `lib/tick.ts`, `lib/rules.ts` |
| **AI** | Gemini Flash with JSON `responseSchema`, zod-validated; chain: main model (8 s timeout) → retry → fallback model → keyword parser | `lib/ai.ts` |
| **Output** | Plain-text Gmail emails in the guest's thread; exact final report; CSV export; dashboard | `lib/emails.ts`, `lib/report.ts`, `app/page.tsx` |

```
lib/
  excel.ts     read .xlsx (case-insensitive sheets/headers, trims, skips blank rows)
  validate.ts  all blocking errors + non-blocking warnings
  store.ts     Neon Postgres: runs(id, created_at, data jsonb), locks, seen_msgs (in-memory fallback for local dev)
  gmail.ts     send (threaded) + read inbox via the Gmail API (OAuth2 refresh token)
  ai.ts        Gemini classifier + keyword fallback ("AI reads")
  rules.ts     state machine, canEmailGuest(), reminders, seating, host actions ("code decides")
  report.ts    dietary rules, exact final email, CSV
  emails.ts    email templates, logged sending, quote stripping
  tick.ts      run creation, reply handling, timers, close-once, inbox matching
tests/         Vitest: seating, veg default, clarify-once, opt-out, reminders, exact format, validation
```

### Storage note
The brief suggested Upstash Redis. This build uses **Neon Postgres** (owner's choice) with the same data model: one JSON document per run (`runs.data`), runs listed newest first (`ORDER BY created_at DESC`), and `SET NX EX`-style locks (`INSERT … ON CONFLICT … WHERE expires_at < now()`). `/api/health` still reports the `redis` field (meaning "database reachable") so tools that expect it keep working.

## Rules (what the code decides)

**Reply states:** `none` · `attending` · `declined` · `unclear` · `unclear_final`, plus the flag `optedOut`.

| Current | Parsed | Result |
|---|---|---|
| any | opt_out | declined + optedOut. No more emails, ever. |
| any | attending | attending. Party and food are stored. `repliedAt` = time of the first clear yes. Ack is sent. |
| any | declined | declined. No more emails. |
| none | unclear | unclear. One clarification is sent. |
| unclear | unclear | unclear_final (not attending). |
| attending/declined | unclear | Earlier answer kept and the reply logged. |

The latest clear answer before close wins. If only the keyword parser could read a reply and it came out unclear, the AI is retried on the next ticks (up to 3 tries in total) before the clarification goes out.

**Seating at close:** candidates are `attending` guests. VIPs go first, then everyone else, each group ordered by `repliedAt`. Whole parties are seated while they fit. A party that doesn't fit is **WAITLISTED** and the loop continues, so a smaller later party can still get in. Emails go out in this order: escalations, waitlist, final headcount.

**Never-email guard:** `canEmailGuest()` in `lib/rules.ts` is the only gate for guest email. It blocks declined and opted-out guests and anything after close (except the waitlist notices sent at close). It also enforces the caps: 2 reminders and 1 clarification.

### Assumptions
- Still unclear after the clarification = **DECLINED** (not attending).
- Opt-out ("stop", "unsubscribe", "leave me alone") = **DECLINED**. Later replies from that guest are ignored.
- Seated person with no food preference = **Vegetarian** (`defaulted: true`, shown in the CSV and on the dashboard).
- Food types and allergies are counted separately, for seated (ATTENDING) parties only.
- Skip-and-continue seating (see above).
- A VIP with no reply is **not counted**. The host gets an `ESCALATION` email for each one.
- The RSVP window starts at upload: `close_at = upload time + rsvp_window_minutes`.
- Reminder *n* is due at `invitedAt + n × gap`, only if that is before close. Each reminder counts once it is attempted, so a failing address is never retried endlessly.
- Replies that arrive after close are logged ("Reply after close: ignored") and change nothing.
- Guest emails are masked in public API responses and the CSV (`as***@example.com`).
- Times in emails are shown in IST (Asia/Kolkata).
- **Gmail sending limit:** Gmail allows about 2.5 sends per second per account. Sends are paced (about 2 per second) and retried when Gmail says "slow down". An upload sends as many invites as fit in about 45 s; the rest stay **queued** (`invites_queued` in the upload response) and each tick sends more until all are out. Reminders blocked by the limit are retried, not counted. A 120-guest list is fully invited within about 2 minutes.
- **Bounces and auto-replies** ("Address not found", out-of-office) arriving in a guest's thread are logged and never read as an RSVP. Bounces show as failed emails on the host desk.

## Setup

```bash
npm install
cp .env.example .env.local   # fill in values
npm test                     # Vitest
npm run dev                  # http://localhost:3000
```
Without `DATABASE_URL` the app uses an in-memory store locally. On Vercel it reports a clear JSON error instead.

### Environment variables

| Var | Purpose |
|---|---|
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` | Gmail API OAuth2 (scopes: `gmail.readonly` + `gmail.compose`, or `gmail.send`) |
| `GMAIL_SENDER` | The Gmail address that sends and receives |
| `GEMINI_API_KEY` | Google AI Studio key (`AIza…`) |
| `GEMINI_MODEL` / `GEMINI_FALLBACK_MODEL` | Default `gemini-3.5-flash` / `gemini-3.5-flash-lite` |
| `DATABASE_URL` | Neon Postgres pooled connection string |
| `CRON_SECRET` | Required by `/api/tick?key=` for the cron job |
| `HOST_KEY` | Required (`x-host-key` header) for host-only actions |
| `APP_URL` | Public URL of the deployment |

If a key is missing, nothing crashes. `/api/health` lists it in `missing_env`, a failed email send is logged as `FAILED: <reason>`, and a missing Gemini key falls back to the keyword parser.

### cron-job.org (the scheduler)
Vercel Hobby cron only runs once a day, so an external scheduler drives the minute-by-minute timers:
1. Sign up at https://cron-job.org and choose **Create cronjob**.
2. URL: `https://<your-app>.vercel.app/api/tick?key=<CRON_SECRET>`
3. Schedule: **every 1 minute**. Request method: GET. Timeout: 30 s (the maximum on the free plan).
4. Save, then **Test run**. The response should be JSON like `{"ok":true,"trigger":"cron",...}`.

**Built-in scheduler (GitHub Actions, no account needed):** `.github/workflows/tick.yml` calls the tick **every minute**. GitHub only starts a scheduled run every 5 minutes (sometimes late), so each run calls `/api/tick` once a minute for 10 minutes, and a newer run cancels the older one: the runs overlap and nothing is missed. It reads the URL from the repo secret `TICK_URL`. cron-job.org is optional on top; both together are safe because ticks are locked per run.

Correct behaviour never depends on the dashboard being open. If a tick takes longer than 20 s, `/api/tick` answers `202 {"still_running":true}` before cron-job.org's 30 s timeout, and the tick keeps running in the background (Next.js `after()`, up to 60 s).

### Is Gmail live? (monitoring)
Every tick reads the inbox, even when no run is open, and records the time. `GET /api/health` reports:
- `gmail`: the refresh token works **and** the authorised account equals `GMAIL_SENDER` (`gmail_account`, `sender_matches`).
- `monitoring.inbox_monitored`: the inbox was read in the last 10 minutes (`last_inbox_read_seconds_ago`).
- `monitoring.cron_active`: a scheduler (cron-job.org every minute, or the GitHub Actions backup every 5) called `/api/tick` in the last 10 minutes.

The dashboard header shows the same thing as a pill: **Gmail live · inbox checked 25s ago**.

**Live-mode checklist after a deploy**
1. `/api/health` → `gmail: true`, `sender_matches: true`, `database: true`.
2. Create the cron-job.org job, wait 2 minutes, then check `/api/health` → `monitoring.cron_active: true`, `inbox_monitored: true`.
3. Upload a small list addressed to your own `+test` addresses → invites arrive in Gmail.
4. Reply from a *different* mailbox (the inbox query is `-from:me`, so replies from the sending account itself are skipped). Within about 1 minute the guest's status changes and an ack email arrives in the same thread.

The OAuth refresh token only stops working if it is revoked (for example `gmail-oauth logout`, removing app access in the Google account, or a password reset). If that happens, `gmail` turns `false` in health and every send is logged as `FAILED` with the reason. Fix it by generating a new token and updating `GOOGLE_REFRESH_TOKEN` in Vercel.

## API

Public (no login):

| Method & path | Returns |
|---|---|
| `POST /api/upload` (multipart field `file`) | 200 `{ ok:true, run_id, guests, invites_sent, invites_failed, close_at, warnings }` or 400 `{ ok:false, errors:[...], host_notified }` |
| `GET /api/runs` | `{ runs:[{ id, event_id, event_name, status, createdAt, closeAt, guests, replied }] }`, newest first |
| `GET /api/runs/:id` | `{ ok, run:{ id, event, createdAt, closeAt, status, warnings, guests:[…], log, report } }` |
| `GET /api/runs/:id/report` | Final email as `text/plain` (409 JSON while still open) |
| `GET /api/runs/:id/export` | CSV `guest_id,name,email,vip,status,seats,food,allergies,defaulted_veg` |
| `GET /api/tick?key=<CRON_SECRET>` | Full tick. Without a key: page tick, at most one per 20 s per run |
| `GET /api/health` | `{ ok, redis, gmail, gemini, missing_env }` (+ error details) |

Host-only (header `x-host-key: <HOST_KEY>`):

| Method & path | Body |
|---|---|
| `POST /api/runs/:id/close` | none (closes only once; a second call returns 409) |
| `POST /api/runs/:id/seat` | `{ "guest_id": "G003", "action": "cancel" \| "promote" }` → emails `[EV] Updated headcount` |
| `POST /api/runs/:id/reply` | `{ "guest_id": "G001", "text": "yes, +1, veg" }` (demo simulator, same AI + rules path as email) |

Every route returns JSON on error (never an HTML 500 page). An unknown run returns 404.

```bash
curl -F file=@BasilBrass_Input_Template.xlsx https://<app>/api/upload
curl https://<app>/api/runs/<run_id>/report
```

## Final email format (parsed by the grader)
```
G001 | ATTENDING | 2
G002 | DECLINED | 0
G003 | WAITLISTED | 0
G004 | NO_REPLY | 0

Total headcount: 2

Dietary requirements:
Vegetarian: 1
Non-vegetarian: 1
Nut allergy: 1
```
Guests appear in file order. Food types come in a fixed order (Vegetarian, Non-vegetarian, Vegan, Jain, Eggetarian), then allergies alphabetically. The section shows `None` when it is empty.
