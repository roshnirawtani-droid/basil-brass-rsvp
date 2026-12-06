"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// ---------- API types (as returned by /api/runs/:id) ----------
type Food = "vegetarian" | "non_vegetarian" | "vegan" | "jain" | "eggetarian";
interface Person { who: "guest" | "plus_one"; food: Food | null; allergies: string[] }
interface Parsed { intent: string; opt_out: boolean; plus_ones: number; people: Person[]; confidence: number; reason: string; source: string }
interface Reply { at: string; text: string; parsed: Parsed | null; note?: string }
interface GuestView {
  guest_id: string; name: string; email: string; vip: boolean; response: string; plusOnes: number; dietary: Person[];
  optedOut: boolean; clarifySent: boolean; remindersSent: number; repliedAt: string | null; pendingAi: boolean; replies: Reply[];
}
interface LogItem { at: string; type: string; kind?: string; to?: string; subject?: string; body?: string; ok?: boolean; error?: string; guest_id?: string; text?: string; parsed?: Parsed | null; note?: string; message?: string }
interface RunView {
  id: string; createdAt: string; closeAt: string; closedAt: string | null; status: "open" | "closed"; warnings: string[];
  event: { event_id: string; event_name: string; venue_capacity: number; host_email: string; reminder_gap_minutes: number; rsvp_window_minutes: number };
  guests: GuestView[]; log: LogItem[]; report: string | null; final: Record<string, { status: string; seats: number }> | null;
}
interface RunSummary { id: string; event_id: string; event_name: string; status: "open" | "closed"; createdAt: string; closeAt: string; guests: number; replied: number }
type UploadResult =
  | { ok: true; run_id: string; guests: number; invites_sent: number; invites_failed: number; invites_queued?: number; close_at: string; warnings: string[] }
  | { ok: false; errors: string[]; host_notified: boolean; error?: string };

const FOOD_LABEL: Record<Food, string> = { vegetarian: "Vegetarian", non_vegetarian: "Non-vegetarian", vegan: "Vegan", jain: "Jain", eggetarian: "Eggetarian" };
const FOOD_ORDER: Food[] = ["vegetarian", "non_vegetarian", "vegan", "jain", "eggetarian"];

const fmt = (iso: string) => new Date(iso).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true });

function statusOf(run: RunView, g: GuestView): string {
  if (run.final) return run.final[g.guest_id]?.status ?? "NO_REPLY";
  if (g.optedOut) return "DECLINED";
  if (g.pendingAi) return "READING";
  return ({ none: "NO_REPLY", attending: "ATTENDING", declined: "DECLINED", unclear: "UNCLEAR", unclear_final: "DECLINED" } as Record<string, string>)[g.response] ?? g.response;
}
const badgeClass = (s: string) =>
  s === "ATTENDING" ? "b-ok" : s === "DECLINED" ? "b-bad" : s === "WAITLISTED" || s === "UNCLEAR" || s === "READING" ? "b-warn" : "b-grey";

function Sparkle({ size = 20 }: { size?: number }) {
  return (
    <svg className="sparkle" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <path fill="currentColor" d="M12 0c.6 6.2 5.8 11.4 12 12-6.2.6-11.4 5.8-12 12-.6-6.2-5.8-11.4-12-12C6.2 11.4 11.4 6.2 12 0z" />
    </svg>
  );
}
const Arrow = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" d="M4 12h15M13 6l6 6-6 6" /></svg>
);

// ============================================================================
export default function Home() {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runsError, setRunsError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [run, setRun] = useState<RunView | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [upload, setUpload] = useState<UploadResult | null>(null);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [hostKey, setHostKey] = useState<string>("");
  const [askKey, setAskKey] = useState<null | ((k: string) => void)>(null);
  const [armed, setArmed] = useState(false);
  const [yesPct, setYesPct] = useState(70);
  const [simGuest, setSimGuest] = useState("");
  const [simText, setSimText] = useState("");
  const [simResult, setSimResult] = useState<unknown>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [health, setHealth] = useState<{ gmail: boolean; gmail_account?: string; monitoring?: { inbox_monitored: boolean; last_inbox_read_at: string | null; cron_active: boolean } } | null>(null);

  useEffect(() => {
    const load = () => fetch("/api/health", { cache: "no-store" }).then((r) => r.json()).then(setHealth).catch(() => setHealth(null));
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, []);

  // ---------- data ----------
  const loadRuns = useCallback(async () => {
    try {
      const r = await fetch("/api/runs", { cache: "no-store" });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "Could not load runs");
      setRuns(j.runs);
      setRunsError(null);
      return j.runs as RunSummary[];
    } catch (e) {
      setRunsError((e as Error).message);
      return [];
    }
  }, []);

  const loadRun = useCallback(async (id: string) => {
    try {
      const r = await fetch(`/api/runs/${encodeURIComponent(id)}`, { cache: "no-store" });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || "Could not load run");
      setRun(j.run);
      setRunError(null);
    } catch (e) {
      setRunError((e as Error).message);
    }
  }, []);

  const tickNow = useCallback(async (id: string | null) => {
    try {
      await fetch(`/api/tick${id ? `?run=${encodeURIComponent(id)}` : ""}`, { cache: "no-store" });
    } catch {
      /* cron-job.org drives correctness; the page tick is a convenience */
    }
  }, []);

  useEffect(() => {
    try { setHostKey(localStorage.getItem("bb_host_key") ?? ""); } catch { /* storage blocked */ }
    const fromUrl = new URLSearchParams(window.location.search).get("run");
    loadRuns().then((rs) => {
      const id = fromUrl && rs.some((r) => r.id === fromUrl) ? fromUrl : rs[0]?.id ?? null;
      if (id) setSelected(id);
    });
  }, [loadRuns]);

  // opening a run triggers a tick, then every 30 s
  useEffect(() => {
    if (!selected) return;
    let stop = false;
    const cycle = async () => {
      await tickNow(selected);
      if (stop) return;
      await loadRun(selected);
      loadRuns();
    };
    loadRun(selected).then(cycle);
    const url = new URL(window.location.href);
    url.searchParams.set("run", selected);
    window.history.replaceState(null, "", url.toString());
    const t = setInterval(cycle, 30_000);
    return () => { stop = true; clearInterval(t); };
  }, [selected, loadRun, loadRuns, tickNow]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);
  useEffect(() => { setArmed(false); setSimResult(null); }, [selected]);
  useEffect(() => {
    if (run && !run.guests.some((g) => g.guest_id === simGuest)) setSimGuest(run.guests[0]?.guest_id ?? "");
  }, [run, simGuest]);

  // ---------- host key ----------
  const withKey = useCallback(
    (fn: (key: string) => Promise<void>) => {
      if (hostKey) return fn(hostKey);
      setAskKey(() => (k: string) => {
        setHostKey(k);
        try { localStorage.setItem("bb_host_key", k); } catch { /* ignore */ }
        fn(k);
      });
    },
    [hostKey],
  );

  async function hostPost(path: string, key: string, body?: unknown) {
    const r = await fetch(path, {
      method: "POST",
      headers: { "x-host-key": key, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json().catch(() => ({ ok: false, error: `HTTP ${r.status}` }));
    if (r.status === 401) {
      setHostKey("");
      try { localStorage.removeItem("bb_host_key"); } catch { /* ignore */ }
    }
    return j;
  }

  // ---------- actions ----------
  async function onUpload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = fileRef.current?.files?.[0];
    const fd = new FormData();
    if (f) fd.append("file", f);
    setUploading(true);
    setUpload(null);
    try {
      const r = await fetch("/api/upload", { method: "POST", body: fd });
      const j = (await r.json()) as UploadResult;
      setUpload(j);
      if (j.ok) {
        await loadRuns();
        setSelected(j.run_id);
        if (fileRef.current) fileRef.current.value = "";
      }
    } catch (err) {
      setUpload({ ok: false, errors: [(err as Error).message], host_notified: false });
    } finally {
      setUploading(false);
    }
  }

  async function onCheckNow() {
    if (!selected) return;
    setBusy("tick");
    await tickNow(selected);
    await loadRun(selected);
    await loadRuns();
    setBusy(null);
    setToast("Inbox checked and timers run");
  }

  function onClose() {
    if (!selected) return;
    if (!armed) { setArmed(true); setTimeout(() => setArmed(false), 4000); return; }
    setArmed(false);
    withKey(async (key) => {
      setBusy("close");
      const j = await hostPost(`/api/runs/${encodeURIComponent(selected)}/close`, key);
      setToast(j.ok ? "Window closed. Final headcount emailed to the host." : j.error);
      await loadRun(selected);
      await loadRuns();
      setBusy(null);
    });
  }

  function onSeat(guest_id: string, action: "cancel" | "promote") {
    if (!selected) return;
    withKey(async (key) => {
      setBusy(`seat-${guest_id}`);
      const j = await hostPost(`/api/runs/${encodeURIComponent(selected)}/seat`, key, { guest_id, action });
      setToast(j.ok ? `${guest_id} ${action === "cancel" ? "cancelled" : "promoted"}. Updated headcount emailed.` : j.error);
      await loadRun(selected);
      setBusy(null);
    });
  }

  function onSimulate(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !simGuest) return;
    withKey(async (key) => {
      setBusy("sim");
      const j = await hostPost(`/api/runs/${encodeURIComponent(selected)}/reply`, key, { guest_id: simGuest, text: simText });
      setSimResult(j);
      if (j.ok) setSimText("");
      await loadRun(selected);
      await loadRuns();
      setBusy(null);
    });
  }

  // ---------- derived ----------
  const d = useMemo(() => (run ? derive(run) : null), [run]);
  const closeMs = run ? Date.parse(run.closeAt) : 0;
  const left = Math.max(0, closeMs - now);
  const countdown = run?.status === "closed" ? "Closed" : left === 0 ? "Closing…" : `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, "0")}`;

  return (
    <div className="page">
      <div className="frame">
        {/* ---------- header ---------- */}
        <header className="topbar">
          <a className="brand" href="/" aria-label="Basil & Brass Events home">
            <span className="mark" aria-hidden="true">B</span>
            <span>
              <div className="brand-name">BASIL &amp; BRASS</div>
              <div className="brand-sub">EVENTS · PUNE</div>
            </span>
          </a>
          <nav className="nav" aria-label="Sections">
            <a href="#upload" className="active">Upload</a>
            <a href="#runs">Runs</a>
            <a href="#guests">Guests</a>
            <a href="#report">Report</a>
            <a href="#activity">Activity</a>
          </nav>
          <div className="icons" style={{ alignItems: "center" }}>
            <LiveStatus health={health} now={now} />
            <a className="icon-btn" href="/api/health" target="_blank" rel="noreferrer" title="System health" aria-label="System health">
              <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" strokeWidth="1.8" d="M12 21s-7.5-4.6-9.3-9.2C1.4 8.4 3.6 5 7 5c2 0 3.4 1.1 5 3 1.6-1.9 3-3 5-3 3.4 0 5.6 3.4 4.3 6.8C19.5 16.4 12 21 12 21z" /></svg>
            </a>
            <button className="icon-btn" type="button" title={hostKey ? "Host key saved (click to change)" : "Enter host key"} aria-label="Host key"
              onClick={() => setAskKey(() => (k: string) => { setHostKey(k); try { localStorage.setItem("bb_host_key", k); } catch { /* ignore */ } setToast("Host key saved"); })}>
              <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" strokeWidth="1.8" d="M6 10V8a6 6 0 1 1 12 0v2M5 10h14v11H5z" /></svg>
            </button>
          </div>
        </header>

        {/* ---------- hero ---------- */}
        <div className="hero">
          <div className="hero-copy">
            <span className="sparkle-top"><Sparkle size={26} /></span>
            <div className="eyebrow" style={{ marginBottom: 10 }}>RSVP agent</div>
            <h1>One headcount <em>everyone</em> agrees on</h1>
            <p>Upload a guest list. Guests reply by email. You get one final number.</p>
            <a className="btn btn-primary" href="#upload">Upload guest list <Arrow /></a>
            <div className="dots" aria-hidden="true">{Array.from({ length: 12 }).map((_, i) => <i key={i} />)}</div>
          </div>
          <div className="hero-art" aria-label="How it works">
            {[
              ["Upload list", "One Excel file per event"],
              ["Guests reply by email", "Plain words, any language"],
              ["AI reads, code decides", "AI extracts, rules seat"],
              ["Final headcount to host", "You forward it to the caterer"],
            ].map(([t, s], i) => (
              <div className="step" key={t}>
                <span className="step-n">{i + 1}</span>
                <b>{t}</b>
                <span>{s}</span>
              </div>
            ))}
          </div>
        </div>

        {/* ---------- 1. upload ---------- */}
        <section id="upload" aria-labelledby="h-upload">
          <div className="section-head"><h2 id="h-upload"><Sparkle /> Start an event</h2></div>
          <div className="upload">
            <form className="card" onSubmit={onUpload} encType="multipart/form-data">
              <div className="drop">
                <svg width="34" height="34" viewBox="0 0 24 24" aria-hidden="true" style={{ color: "var(--red)" }}><path fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" d="M12 16V4m0 0L7 9m5-5 5 5M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" /></svg>
                <label htmlFor="file" className="small muted">Guest list (.xlsx, max 5 MB) with sheets <b>Guests</b> and <b>Event</b></label>
                <input id="file" ref={fileRef} type="file" name="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" />
              </div>
              <div className="actions" style={{ marginTop: 14 }}>
                <button className="btn btn-primary" type="submit" disabled={uploading}>{uploading ? "Uploading & sending invites…" : "Upload & start"} {!uploading && <Arrow />}</button>
                <a className="btn btn-ghost" href="/BasilBrass_Input_Template.xlsx" download>Download sample template</a>
              </div>
            </form>
            <div className="card" style={{ background: "var(--sky)", border: 0 }}>
              <h3>What happens next</h3>
              <ol className="small" style={{ margin: 0, paddingLeft: 18 }}>
                <li>Every guest gets an invite email right away.</li>
                <li>Silent guests get up to 2 reminders; unclear replies get one quick check.</li>
                <li>When the window closes, seats go to VIPs first, then by reply time.</li>
                <li>The host gets one <b>Final headcount</b> email to review and forward to the caterer.</li>
              </ol>
            </div>
          </div>
          <div aria-live="polite">
            {upload && !upload.ok && (
              <div className="alert alert-bad" data-result="rejected" role="alert">
                <b>Upload rejected. No guest emails were sent.</b>
                {upload.host_notified && <span> The host has been emailed the list of errors.</span>}
                <ul>{(upload.errors ?? [upload.error ?? "Unknown error"]).map((e, i) => <li key={i}>{e}</li>)}</ul>
              </div>
            )}
            {upload && upload.ok && (
              <div className="alert alert-ok" data-result="accepted" role="status">
                <b>Accepted.</b> Run <code>{upload.run_id}</code>: {upload.guests} guests, {upload.invites_sent} invites sent
                {upload.invites_failed ? `, ${upload.invites_failed} failed` : ""}
                {upload.invites_queued ? `, ${upload.invites_queued} queued (they go out over the next minutes to stay within Gmail's sending limit)` : ""}. RSVPs close at {fmt(upload.close_at)}.
                {upload.warnings.length > 0 && (
                  <ul className="alert-warn">{upload.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                )}
              </div>
            )}
          </div>
        </section>

        {/* ---------- 2. runs ---------- */}
        <section id="runs" aria-labelledby="h-runs">
          <div className="section-head">
            <h2 id="h-runs"><Sparkle /> Runs</h2>
            <button className="round" type="button" onClick={() => loadRuns()} aria-label="Refresh runs" title="Refresh">
              <svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" d="M20 12a8 8 0 1 1-2.3-5.6M20 4v5h-5" /></svg>
            </button>
          </div>
          {runsError && <div className="alert alert-bad" role="alert">{runsError}</div>}
          {runs.length === 0 && !runsError ? (
            <div className="card empty">No runs yet. Upload a guest list to start one.</div>
          ) : (
            <div className="chips" role="list">
              {runs.map((r) => (
                <button key={r.id} role="listitem" type="button" className={`chip ${r.id === selected ? "sel" : ""}`} onClick={() => setSelected(r.id)} aria-pressed={r.id === selected}>
                  <span className={`dot ${r.status}`} aria-label={r.status} />
                  <b>{r.event_id}</b> <span className="muted">{r.event_name}</span>
                  <span>{r.replied}/{r.guests} replied</span>
                </button>
              ))}
            </div>
          )}
        </section>

        {runError && <div className="alert alert-bad" role="alert">{runError}</div>}

        {run && d && (
          <>
            {/* ---------- 3. run header ---------- */}
            <section aria-labelledby="h-run">
              <div className="card" style={{ padding: 24 }}>
                <div className="run-head">
                  <div>
                    <div className="eyebrow">{run.event.event_id} · run {run.id}</div>
                    <div className="run-title" id="h-run">{run.event.event_name}</div>
                    <div className="small muted">
                      Host {run.event.host_email} · capacity {run.event.venue_capacity} · reminders every {run.event.reminder_gap_minutes} min · window {run.event.rsvp_window_minutes} min
                    </div>
                    <div className="small muted">Opened {fmt(run.createdAt)} · closes {fmt(run.closeAt)}</div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <span className={`pill ${run.status === "open" ? "pill-open" : "pill-closed"}`}>
                      <span className={`dot ${run.status}`} /> {run.status === "open" ? "Open" : "Closed"}
                    </span>
                    <div className="countdown" aria-live="off">{countdown}</div>
                    <div className="small muted">{run.status === "open" ? "until RSVPs close" : run.closedAt ? `at ${fmt(run.closedAt)}` : ""}</div>
                  </div>
                </div>
                {run.warnings.length > 0 && (
                  <div className="alert alert-ok alert-warn" style={{ background: "var(--warn-bg)", borderColor: "#efd9a6" }}>
                    <b>Warnings</b><ul>{run.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                  </div>
                )}
                <div className="stats">
                  <div className="stat"><div><div className="lbl">Invited</div><div className="sub">{d.invFailed ? `${d.invFailed} failed` : "all guests"}</div></div><div className="big">{d.invited}</div></div>
                  <div className="stat"><div><div className="lbl">Replied</div><div className="sub">{d.attendingParties} yes · {d.declinedN} no</div></div><div className="big">{d.replied}</div></div>
                  <div className="stat">
                    <div><div className="lbl">Seats</div><div className="sub">{run.final ? "seated" : d.seats > run.event.venue_capacity ? "requested · over capacity" : "requested so far"}</div></div>
                    <div>
                      <div className="big">{d.seats}<span style={{ fontSize: 22 }} className="muted">/{run.event.venue_capacity}</span></div>
                      <div className="bar" role="progressbar" aria-valuemin={0} aria-valuemax={run.event.venue_capacity} aria-valuenow={d.seats} aria-label="Seats used">
                        <i style={{ width: `${Math.min(100, (d.seats / run.event.venue_capacity) * 100)}%` }} />
                      </div>
                    </div>
                  </div>
                  <div className="stat"><div><div className="lbl">Reminders</div><div className="sub">max 2 per guest</div></div><div className="big">{d.reminders}</div></div>
                </div>
                <div className="actions" style={{ marginTop: 18 }}>
                  <button className="btn btn-primary" type="button" onClick={onCheckNow} disabled={busy === "tick"}>
                    {busy === "tick" ? "Checking…" : "Check inbox & run timers now"}
                  </button>
                  {run.status === "open" && (
                    <button className={`btn btn-danger ${armed ? "armed" : ""}`} type="button" onClick={onClose} disabled={busy === "close"}>
                      {busy === "close" ? "Closing…" : armed ? "Click again to confirm close" : "Close window now (demo)"}
                    </button>
                  )}
                  <a className="btn btn-ghost" href={`/api/runs/${encodeURIComponent(run.id)}/export`}>Download CSV</a>
                </div>
              </div>
            </section>

            {/* ---------- 4. host desk ---------- */}
            <section aria-labelledby="h-attn">
              <div className="section-head"><h2 id="h-attn"><Sparkle /> Needs your attention</h2></div>
              <div className="attn">
                {d.attention.map((a) => (
                  <div key={a.t} className={`attn-item ${a.n ? "hot" : ""}`}>
                    <div className="n">{a.n}</div>
                    <div className="t">{a.t}</div>
                    <div className="d">{a.d || "None"}</div>
                  </div>
                ))}
              </div>
            </section>

            {/* ---------- 5. catering planner ---------- */}
            <section aria-labelledby="h-plan">
              <div className="section-head"><h2 id="h-plan"><Sparkle /> Catering planner</h2></div>
              <div className="grid2">
                {run.status === "open" ? (
                  <div className="card">
                    <div className="eyebrow">While RSVPs are open</div>
                    <div className="kv"><span>Confirmed seats</span><b>{d.seats}</b></div>
                    <div className="kv"><span>Pending guests (no clear answer yet)</span><b>{d.pending}</b></div>
                    <label className="field" style={{ marginTop: 12 }}>
                      Assume {yesPct}% of pending guests say yes
                      <input type="range" min={0} max={100} step={5} value={yesPct} onChange={(e) => setYesPct(Number(e.target.value))} aria-valuetext={`${yesPct}%`} />
                    </label>
                    <div className="eyebrow" style={{ marginTop: 10 }}>Suggested guarantee</div>
                    <div className="guarantee">{Math.min(run.event.venue_capacity, d.seats + Math.round((d.pending * yesPct) / 100))}</div>
                    <div className="small muted">Never above capacity ({run.event.venue_capacity}).</div>
                  </div>
                ) : (
                  <div className="card">
                    <div className="eyebrow">After close</div>
                    <div className="kv"><span>Seated</span><b>{d.seats}</b></div>
                    <div className="kv"><span>Free seats</span><b>{run.event.venue_capacity - d.seats}</b></div>
                    <div className="kv"><span>Waitlisted parties</span><b>{d.waitlisted.length}</b></div>
                  </div>
                )}
                <div className="card" style={{ background: "var(--peach)", border: 0 }}>
                  <div className="eyebrow">{run.final ? "Seated guests" : "Confirmed so far"}: food &amp; allergies</div>
                  {d.food.length === 0 && d.allergies.length === 0 ? <p className="muted">None yet.</p> : (
                    <>
                      {d.food.map((f) => <div className="kv" key={f.label}><span>{f.label}</span><b>{f.count}</b></div>)}
                      {d.allergies.map((f) => <div className="kv" key={f.label}><span>{f.label}</span><b>{f.count}</b></div>)}
                    </>
                  )}
                  {d.defaulted > 0 && <p className="small muted" style={{ marginBottom: 0 }}>{d.defaulted} vegetarian by default (no preference given).</p>}
                  <div style={{ marginTop: 12 }}><a className="btn btn-ghost btn-sm" href={`/api/runs/${encodeURIComponent(run.id)}/export`}>Download CSV</a></div>
                </div>
              </div>
            </section>

            {/* ---------- 6. guests ---------- */}
            <section id="guests" aria-labelledby="h-guests">
              <div className="section-head"><h2 id="h-guests"><Sparkle /> Guests</h2><span className="small muted">{run.guests.length} on the list</span></div>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr><th>ID</th><th>Name</th><th>Status</th><th>Plus-ones</th><th>Food</th><th>Allergies</th><th>Reminders</th><th>Opted out</th><th>Host action</th></tr>
                  </thead>
                  <tbody>
                    {run.guests.map((g) => {
                      const s = statusOf(run, g);
                      const counted = g.response === "attending" && !g.optedOut;
                      return (
                        <tr key={g.guest_id}>
                          <td><code>{g.guest_id}</code></td>
                          <td>{g.name}{g.vip && <span className="vip">VIP</span>}<div className="small muted">{g.email}</div></td>
                          <td><span className={`badge ${badgeClass(s)}`}>{s}</span>{g.clarifySent && <div className="small muted">clarification sent</div>}</td>
                          <td>{counted ? g.plusOnes : "–"}</td>
                          <td className="small">{counted ? foodText(g) : "–"}</td>
                          <td className="small">{counted ? Array.from(new Set(g.dietary.flatMap((p) => p.allergies))).join(", ") || "–" : "–"}</td>
                          <td>{g.remindersSent}/2</td>
                          <td>{g.optedOut ? <span className="badge b-bad">Yes</span> : "No"}</td>
                          <td>
                            {run.final && s === "ATTENDING" && (
                              <button className="btn btn-danger btn-sm" type="button" disabled={busy === `seat-${g.guest_id}`} onClick={() => onSeat(g.guest_id, "cancel")}>Cancel seat</button>
                            )}
                            {run.final && s === "WAITLISTED" && (
                              <button className="btn btn-primary btn-sm" type="button" disabled={busy === `seat-${g.guest_id}` || 1 + g.plusOnes > run.event.venue_capacity - d.seats}
                                title={1 + g.plusOnes > run.event.venue_capacity - d.seats ? "Party does not fit" : ""} onClick={() => onSeat(g.guest_id, "promote")}>Promote</button>
                            )}
                            {!run.final && <span className="muted small">after close</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* ---------- 7. final report ---------- */}
            <section id="report" aria-labelledby="h-report">
              <div className="section-head"><h2 id="h-report"><Sparkle /> Final report</h2>
                {run.report && <a className="btn btn-ghost btn-sm" href={`/api/runs/${encodeURIComponent(run.id)}/report`} target="_blank" rel="noreferrer">Open as text <Arrow /></a>}
              </div>
              {run.report ? (
                <>
                  <div className="small muted" style={{ marginBottom: 8 }}>Subject: [{run.event.event_id}] Final headcount · to {run.event.host_email}</div>
                  <pre className="report" aria-label="Final headcount email">{run.report}</pre>
                </>
              ) : (
                <div className="card empty">The final headcount is emailed to the host when the window closes ({fmt(run.closeAt)}).</div>
              )}
            </section>

            {/* ---------- 8. simulator ---------- */}
            <section aria-labelledby="h-sim">
              <div className="section-head"><h2 id="h-sim"><Sparkle /> Simulate a guest reply</h2><span className="small muted">Demo: same AI + rules path as a real email</span></div>
              <form className="card" onSubmit={onSimulate}>
                <div className="sim">
                  <label className="field">Guest
                    <select className="input" value={simGuest} onChange={(e) => setSimGuest(e.target.value)}>
                      {run.guests.map((g) => <option key={g.guest_id} value={g.guest_id}>{g.guest_id} · {g.name}</option>)}
                    </select>
                  </label>
                  <label className="field">Reply text
                    <input className="input" value={simText} onChange={(e) => setSimText(e.target.value)} placeholder='e.g. "Yes! Bringing my wife, both veg, I have a nut allergy"' />
                  </label>
                  <button className="btn btn-primary" type="submit" disabled={busy === "sim"}>{busy === "sim" ? "Reading…" : "Send"} <Arrow /></button>
                </div>
                {simResult != null && <pre className="json" aria-label="Parsed result">{JSON.stringify(simResult, null, 2)}</pre>}
              </form>
            </section>

            {/* ---------- 9. activity ---------- */}
            <section id="activity" aria-labelledby="h-act">
              <div className="section-head"><h2 id="h-act"><Sparkle /> Activity</h2><span className="small muted">newest first</span></div>
              <div className="card" style={{ padding: "6px 16px" }}>
                {run.log.length === 0 ? <div className="empty">Nothing yet.</div> : (
                  <ul className="timeline">
                    {run.log.map((l, i) => <LogRow key={i} l={l} />)}
                  </ul>
                )}
              </div>
            </section>
          </>
        )}

        <footer>Basil &amp; Brass Events · AI reads, code decides · the app never contacts the caterer</footer>
      </div>

      {askKey && <KeyModal onCancel={() => setAskKey(null)} onSave={(k) => { const cb = askKey; setAskKey(null); cb(k); }} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

// ============================================================================
function LiveStatus({ health, now }: { health: { gmail: boolean; gmail_account?: string; monitoring?: { inbox_monitored: boolean; last_inbox_read_at: string | null; cron_active: boolean } } | null; now: number }) {
  if (!health) return null;
  const m = health.monitoring;
  const live = health.gmail && !!m?.inbox_monitored;
  const ago = m?.last_inbox_read_at ? Math.max(0, Math.round((now - Date.parse(m.last_inbox_read_at)) / 1000)) : null;
  const text = !health.gmail ? "Gmail not connected" : live ? `Gmail live · inbox checked ${ago! < 60 ? `${ago}s` : `${Math.round(ago! / 60)}m`} ago` : "Gmail connected · inbox not being checked";
  return (
    <span className={`pill ${live ? "pill-open" : "pill-closed"}`} style={!health.gmail ? { background: "var(--bad-bg)", color: "var(--bad)" } : undefined}
      title={`${health.gmail_account ?? ""}${m ? ` · cron ${m.cron_active ? "active" : "not active"}` : ""}`} role="status">
      <span className={`dot ${live ? "open" : "closed"}`} /> {text}
    </span>
  );
}

function foodText(g: GuestView): string {
  const want = 1 + g.plusOnes;
  const people = [...g.dietary];
  while (people.length < want) people.push({ who: "plus_one", food: null, allergies: [] });
  return people.slice(0, want).map((p) => (p.food ? FOOD_LABEL[p.food] : "Veg (default)")).join(", ");
}

function derive(run: RunView) {
  const invites = run.log.filter((l) => l.type === "email" && l.kind === "invite");
  const invFailed = invites.filter((l) => !l.ok).length;
  const replied = run.guests.filter((g) => g.response !== "none" || g.optedOut).length;
  const attending = run.guests.filter((g) => g.response === "attending" && !g.optedOut);
  const counted = run.final ? run.guests.filter((g) => run.final![g.guest_id]?.status === "ATTENDING") : attending;
  const seats = run.final
    ? Object.values(run.final).reduce((s, e) => s + (e.status === "ATTENDING" ? e.seats : 0), 0)
    : attending.reduce((s, g) => s + 1 + g.plusOnes, 0);
  const foods = new Map<Food, number>();
  const allergies = new Map<string, number>();
  let defaulted = 0;
  for (const g of counted) {
    const people = [...g.dietary];
    while (people.length < 1 + g.plusOnes) people.push({ who: "plus_one", food: null, allergies: [] });
    for (const p of people.slice(0, 1 + g.plusOnes)) {
      const f = p.food ?? "vegetarian";
      if (!p.food) defaulted++;
      foods.set(f, (foods.get(f) ?? 0) + 1);
      for (const a of p.allergies) {
        const l = a.charAt(0).toUpperCase() + a.slice(1) + " allergy";
        allergies.set(l, (allergies.get(l) ?? 0) + 1);
      }
    }
  }
  const silentVips = run.guests.filter((g) => g.vip && g.response === "none" && !g.optedOut);
  const unclear = run.guests.filter((g) => g.response === "unclear" || g.response === "unclear_final" || g.pendingAi);
  const withAllergies = counted.filter((g) => g.dietary.some((p) => p.allergies.length));
  const backup = run.guests.filter((g) => g.replies.some((r) => r.parsed?.source === "rules"));
  const opted = run.guests.filter((g) => g.optedOut);
  const failed = run.log.filter((l) => (l.type === "email" && l.ok === false) || (l.type === "error" && /bounced/.test(l.message ?? "")));
  const waitlisted = run.final ? run.guests.filter((g) => run.final![g.guest_id]?.status === "WAITLISTED") : [];
  const ids = (gs: GuestView[]) => gs.map((g) => g.guest_id).join(", ");
  return {
    invited: run.guests.length,
    invFailed,
    replied,
    attendingParties: attending.length,
    declinedN: run.guests.filter((g) => g.response === "declined" || g.optedOut).length,
    seats,
    reminders: run.guests.reduce((s, g) => s + g.remindersSent, 0),
    pending: run.guests.filter((g) => g.response === "none" || g.response === "unclear").length,
    food: FOOD_ORDER.filter((f) => foods.get(f)).map((f) => ({ label: FOOD_LABEL[f], count: foods.get(f)! })),
    allergies: [...allergies.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([label, count]) => ({ label, count })),
    defaulted,
    waitlisted,
    attention: [
      { t: "Silent VIPs", n: silentVips.length, d: ids(silentVips) },
      { t: "Unclear replies", n: unclear.length, d: ids(unclear) },
      { t: "Allergies", n: withAllergies.length, d: ids(withAllergies) },
      { t: "Read by backup parser", n: backup.length, d: ids(backup) },
      { t: "Opted out", n: opted.length, d: ids(opted) },
      { t: "Failed emails", n: failed.length, d: failed.slice(0, 3).map((f) => (f.type === "email" ? `${f.kind} → ${f.to}` : (f.message ?? "").split(":")[0])).join("; ") },
      { t: "Waitlisted", n: waitlisted.length, d: ids(waitlisted) },
      { t: "Defaulted to veg", n: defaulted, d: defaulted ? "No food preference given" : "" },
    ],
  };
}

const TAG_STYLE: Record<string, [string, string]> = {
  invite: ["var(--info-bg)", "var(--info)"],
  reminder: ["var(--warn-bg)", "var(--warn)"],
  clarify: ["var(--warn-bg)", "var(--warn)"],
  ack: ["var(--ok-bg)", "var(--ok)"],
  waitlist: ["var(--warn-bg)", "var(--warn)"],
  escalation: ["var(--bad-bg)", "var(--bad)"],
  final: ["#17261d", "#f3ead6"],
  final_update: ["#17261d", "#f3ead6"],
  rejection: ["var(--bad-bg)", "var(--bad)"],
  reply: ["#f8c9d1", "#b51d24"],
  info: ["var(--grey-bg)", "var(--grey)"],
  error: ["var(--bad-bg)", "var(--bad)"],
};

function LogRow({ l }: { l: LogItem }) {
  const key = l.type === "email" ? l.kind ?? "email" : l.type;
  const [bg, fg] = TAG_STYLE[key] ?? TAG_STYLE.info;
  return (
    <li>
      <time dateTime={l.at}>{fmtTime(l.at)}</time>
      <span><span className="tag" style={{ background: bg, color: fg }}>{key.replace("_", " ")}</span></span>
      <div>
        {l.type === "email" && (
          <details>
            <summary>
              {l.ok ? "Sent" : <b style={{ color: "var(--bad)" }}>FAILED</b>} to {l.to}: {l.subject}
              {l.error && <div className="small" style={{ color: "var(--bad)" }}>{l.error}</div>}
            </summary>
            <pre>{l.body}</pre>
          </details>
        )}
        {l.type === "reply" && (
          <details>
            <summary><b>{l.guest_id}</b>: “{(l.text ?? "").slice(0, 120) || "(empty)"}” <span className="muted">→ {l.note}</span></summary>
            <pre>{JSON.stringify(l.parsed, null, 2)}</pre>
          </details>
        )}
        {(l.type === "info" || l.type === "error") && <span style={l.type === "error" ? { color: "var(--bad)" } : undefined}>{l.message}</span>}
      </div>
    </li>
  );
}

function KeyModal({ onSave, onCancel }: { onSave: (k: string) => void; onCancel: () => void }) {
  const [v, setV] = useState("");
  return (
    <div className="modal-back" role="dialog" aria-modal="true" aria-labelledby="key-title" onKeyDown={(e) => e.key === "Escape" && onCancel()}>
      <form className="modal" onSubmit={(e) => { e.preventDefault(); if (v.trim()) onSave(v.trim()); }}>
        <h3 id="key-title">Host key</h3>
        <p className="small muted">Host actions (close, seat changes, simulated replies) need the host key. It is saved in this browser only.</p>
        <input className="input" type="password" autoFocus value={v} onChange={(e) => setV(e.target.value)} aria-label="Host key" />
        <div className="actions" style={{ marginTop: 14, justifyContent: "flex-end" }}>
          <button className="btn btn-ghost" type="button" onClick={onCancel}>Cancel</button>
          <button className="btn btn-primary" type="submit">Save</button>
        </div>
      </form>
    </div>
  );
}
