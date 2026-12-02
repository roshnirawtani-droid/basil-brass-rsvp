import { describe, expect, it } from "vitest";
import type { Guest, Parsed, Run } from "@/lib/types";
import { applyReply, canEmailGuest, computeSeating, dueReminder, hostSeatAction, sanitizeParsed } from "@/lib/rules";
import { buildCsv, buildReport, dietary } from "@/lib/report";
import { keywordParse } from "@/lib/ai";
import { stripQuoted } from "@/lib/emails";
import { matchMessage, createRun } from "@/lib/tick";

const T0 = Date.parse("2026-12-02T10:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

function guest(id: string, o: Partial<Guest> = {}): Guest {
  return {
    guest_id: id, name: id, email: `${id.toLowerCase()}@x.com`, vip: false, row: 2,
    response: "none", optedOut: false, plusOnes: 0, people: [], repliedAt: null, invitedAt: at(0),
    threadId: null, threadIds: [], messageId: null, remindersSent: 0, clarifySent: false, replies: [], pending: null,
    ...o,
  };
}
const attending = (id: string, plus: number, repliedMin: number, o: Partial<Guest> = {}) =>
  guest(id, { response: "attending", plusOnes: plus, repliedAt: at(repliedMin), ...o });

const P = (o: Partial<Parsed>): Parsed =>
  sanitizeParsed({ intent: "attending", opt_out: false, plus_ones: 0, people: [], confidence: 0.9, reason: "", source: "gemini", ...o });

describe("seating", () => {
  it("seats VIPs first, then by reply time", () => {
    const gs = [attending("G1", 0, 1), attending("G2", 0, 2), attending("G3", 0, 5, { vip: true })];
    const f = computeSeating(gs, 2);
    expect(f.G3).toEqual({ status: "ATTENDING", seats: 1 });
    expect(f.G1).toEqual({ status: "ATTENDING", seats: 1 });
    expect(f.G2).toEqual({ status: "WAITLISTED", seats: 0 });
  });
  it("seats whole parties only and continues past a party that does not fit", () => {
    const gs = [attending("G1", 2, 1), attending("G2", 3, 2), attending("G3", 0, 3)];
    const f = computeSeating(gs, 5);
    expect(f.G1).toEqual({ status: "ATTENDING", seats: 3 });
    expect(f.G2).toEqual({ status: "WAITLISTED", seats: 0 }); // 4 does not fit in 2
    expect(f.G3).toEqual({ status: "ATTENDING", seats: 1 }); // smaller later party fits
  });
  it("capacity smaller than one party", () => {
    const f = computeSeating([attending("G1", 4, 1)], 3);
    expect(f.G1.status).toBe("WAITLISTED");
  });
  it("maps declined / unclear / opted out / none", () => {
    const f = computeSeating(
      [guest("A", { response: "declined" }), guest("B", { response: "unclear" }), guest("C", { response: "unclear_final" }),
       guest("D", { response: "declined", optedOut: true }), guest("E")],
      10,
    );
    expect([f.A, f.B, f.C, f.D].map((x) => x.status)).toEqual(["DECLINED", "DECLINED", "DECLINED", "DECLINED"]);
    expect(f.E).toEqual({ status: "NO_REPLY", seats: 0 });
  });
  it("everyone declines / everyone silent", () => {
    expect(buildReport([guest("A", { response: "declined" })], computeSeating([guest("A", { response: "declined" })], 5)))
      .toBe("A | DECLINED | 0\n\nTotal headcount: 0\n\nDietary requirements:\nNone");
    const silent = [guest("A"), guest("B", { vip: true })];
    expect(buildReport(silent, computeSeating(silent, 5))).toContain("B | NO_REPLY | 0");
  });
  it("host promote only if party fits; cancel frees seats", () => {
    const gs = [attending("G1", 1, 1), attending("G2", 1, 2)];
    const run = { guests: gs, event: { venue_capacity: 3 } as Run["event"], final: computeSeating(gs, 3) };
    expect(run.final.G2.status).toBe("WAITLISTED");
    const bad = hostSeatAction(run, "G2", "promote");
    expect(bad.ok).toBe(false);
    const c = hostSeatAction(run, "G1", "cancel");
    expect(c.ok && c.final.G1.status).toBe("DECLINED");
    if (c.ok) {
      const p = hostSeatAction({ ...run, final: c.final }, "G2", "promote");
      expect(p.ok && p.final.G2).toEqual({ status: "ATTENDING", seats: 2 });
    }
  });
});

describe("dietary", () => {
  it("defaults unstated food to vegetarian and counts allergies separately", () => {
    const g1 = attending("G1", 1, 1, { people: [{ who: "guest", food: "non_vegetarian", allergies: ["nut"] }, { who: "plus_one", food: null, allergies: [] }] });
    const g2 = attending("G2", 0, 2); // no food stated at all
    const g3 = guest("G3", { response: "declined" });
    const f = computeSeating([g1, g2, g3], 10);
    const d = dietary([g1, g2, g3], f);
    expect(d.food).toEqual([{ label: "Vegetarian", count: 2 }, { label: "Non-vegetarian", count: 1 }]);
    expect(d.allergies).toEqual([{ label: "Nut allergy", count: 1 }]);
    expect(d.defaulted).toBe(2);
  });
  it("only seated parties count", () => {
    const g1 = attending("G1", 0, 1, { people: [{ who: "guest", food: "vegan", allergies: ["gluten"] }] });
    const g2 = attending("G2", 0, 2, { people: [{ who: "guest", food: "jain", allergies: [] }] });
    const f = computeSeating([g1, g2], 1);
    expect(dietary([g1, g2], f).food).toEqual([{ label: "Vegan", count: 1 }]);
  });
});

describe("final report format", () => {
  it("matches the exact spec layout", () => {
    const gs = [
      attending("G001", 1, 1, { people: [{ who: "guest", food: "vegetarian", allergies: [] }, { who: "plus_one", food: "non_vegetarian", allergies: ["nut"] }] }),
      guest("G002", { response: "declined" }),
      attending("G003", 3, 5),
      guest("G004", { vip: true }),
    ];
    const r = buildReport(gs, computeSeating(gs, 3));
    expect(r).toBe(
      [
        "G001 | ATTENDING | 2",
        "G002 | DECLINED | 0",
        "G003 | WAITLISTED | 0",
        "G004 | NO_REPLY | 0",
        "",
        "Total headcount: 2",
        "",
        "Dietary requirements:",
        "Vegetarian: 1",
        "Non-vegetarian: 1",
        "Nut allergy: 1",
      ].join("\n"),
    );
  });
  it("food types in fixed order, then allergies alphabetically", () => {
    const g = attending("A", 4, 1, {
      people: [
        { who: "guest", food: "eggetarian", allergies: ["soy"] },
        { who: "plus_one", food: "jain", allergies: ["gluten"] },
        { who: "plus_one", food: "vegan", allergies: [] },
        { who: "plus_one", food: "non_vegetarian", allergies: ["dairy"] },
        { who: "plus_one", food: "vegetarian", allergies: [] },
      ],
    });
    const lines = buildReport([g], computeSeating([g], 10)).split("Dietary requirements:\n")[1].split("\n");
    expect(lines).toEqual(["Vegetarian: 1", "Non-vegetarian: 1", "Vegan: 1", "Jain: 1", "Eggetarian: 1", "Dairy allergy: 1", "Gluten allergy: 1", "Soy allergy: 1"]);
  });
  it("CSV header", () => {
    expect(buildCsv([guest("A")], null).split("\n")[0]).toBe("guest_id,name,email,vip,status,seats,food,allergies,defaulted_veg");
  });
});

describe("reply state machine", () => {
  it("clarifies once, then unclear_final", () => {
    const r1 = applyReply(guest("A"), P({ intent: "unclear" }), at(1));
    expect(r1.guest.response).toBe("unclear");
    expect(r1.send).toEqual(["clarify"]);
    const g = { ...r1.guest, clarifySent: true };
    const r2 = applyReply(g, P({ intent: "unclear" }), at(2));
    expect(r2.guest.response).toBe("unclear_final");
    expect(r2.send).toEqual([]);
    const sim = { status: "open" as const, closeAt: at(60) };
    expect(canEmailGuest(sim, g, "clarify", T0)).toBe(false);
  });
  it("unclear keeps an earlier clear answer", () => {
    const r = applyReply(attending("A", 1, 1), P({ intent: "unclear" }), at(2));
    expect(r.guest.response).toBe("attending");
    expect(r.guest.plusOnes).toBe(1);
  });
  it("latest clear answer wins; repliedAt is the first clear yes", () => {
    let g = applyReply(guest("A"), P({ intent: "attending" }), at(1)).guest;
    g = applyReply(g, P({ intent: "declined" }), at(2)).guest;
    expect(g.response).toBe("declined");
    g = applyReply(g, P({ intent: "attending", plus_ones: 1 }), at(3)).guest;
    expect(g.response).toBe("attending");
    expect(g.repliedAt).toBe(at(1));
  });
  it("opt-out = declined + optedOut, never emailed again", () => {
    const r = applyReply(guest("A"), P({ intent: "declined", opt_out: true }), at(1));
    expect(r.guest.response).toBe("declined");
    expect(r.guest.optedOut).toBe(true);
    const run = { status: "open" as const, closeAt: at(60) };
    for (const k of ["invite", "reminder", "clarify", "ack", "waitlist"] as const) expect(canEmailGuest(run, r.guest, k, T0)).toBe(false);
  });
  it("attending sends an ack, declined never emailed again", () => {
    const r = applyReply(guest("A"), P({ intent: "attending" }), at(1));
    expect(r.send).toEqual(["ack"]);
    const d = applyReply(guest("B"), P({ intent: "declined" }), at(1)).guest;
    expect(canEmailGuest({ status: "open", closeAt: at(60) }, d, "reminder", T0)).toBe(false);
  });
  it("no guest email after close except waitlist", () => {
    const g = attending("A", 0, 1);
    expect(canEmailGuest({ status: "closed", closeAt: at(60) }, g, "ack", T0)).toBe(false);
    expect(canEmailGuest({ status: "open", closeAt: at(0) }, g, "ack", T0 + 1)).toBe(false);
    expect(canEmailGuest({ status: "closed", closeAt: at(60) }, g, "waitlist", T0)).toBe(true);
  });
});

describe("guardrails", () => {
  it("clamps plus_ones and forces people.length = 1 + plus_ones", () => {
    const p = P({ intent: "attending", plus_ones: 50, people: [] });
    expect(p.plus_ones).toBe(10);
    expect(p.people.length).toBe(11);
    const n = P({ intent: "attending", plus_ones: -3 });
    expect(n.plus_ones).toBe(0);
    expect(n.people.length).toBe(1);
  });
  it("opt_out forces declined", () => {
    expect(P({ intent: "attending", opt_out: true }).intent).toBe("declined");
  });
});

describe("reminders", () => {
  it("reminder n due at invitedAt + n*gap, max 2, only before close", () => {
    const close = T0 + 45 * 60_000;
    const g = guest("A");
    expect(dueReminder(g, 15, close, T0 + 14 * 60_000)).toBe(0);
    expect(dueReminder(g, 15, close, T0 + 15 * 60_000)).toBe(1);
    expect(dueReminder({ ...g, remindersSent: 1 }, 15, close, T0 + 20 * 60_000)).toBe(0);
    expect(dueReminder({ ...g, remindersSent: 1 }, 15, close, T0 + 30 * 60_000)).toBe(2);
    expect(dueReminder({ ...g, remindersSent: 2 }, 15, close, T0 + 44 * 60_000)).toBe(0);
    expect(dueReminder(g, 15, close, close)).toBe(0);
  });
  it("no reminders when gap >= window", () => {
    const close = T0 + 10 * 60_000;
    expect(dueReminder(guest("A"), 10, close, T0 + 10 * 60_000)).toBe(0);
    expect(dueReminder(guest("A"), 15, close, T0 + 9 * 60_000)).toBe(0);
  });
  it("never reminds someone who replied", () => {
    expect(dueReminder(attending("A", 0, 1), 1, T0 + 60 * 60_000, T0 + 5 * 60_000)).toBe(0);
    expect(dueReminder(guest("A", { response: "unclear" }), 1, T0 + 60 * 60_000, T0 + 5 * 60_000)).toBe(0);
  });
});

describe("keyword parser (backup)", () => {
  it.each([
    ["Yes! I'll bring my wife, we are both veg", "attending", 1],
    ["yes, coming", "attending", 0],
    ["Yes, we are 3 in total", "attending", 2],
    ["maybe, let me check", "unclear", 0],
    ["Sorry, can't make it", "declined", 0],
    ["haan aaunga", "attending", 0],
    ["nahi aa paunga", "declined", 0],
    ["Yes coming, no allergies", "attending", 0],
  ])("%s", (text, intent, plus) => {
    const p = sanitizeParsed(keywordParse(text));
    expect(p.intent).toBe(intent);
    expect(p.plus_ones).toBe(plus);
  });
  it("stop = opt out", () => {
    const p = sanitizeParsed(keywordParse("STOP"));
    expect(p.opt_out).toBe(true);
    expect(p.intent).toBe("declined");
  });
  it("both veg applies to all", () => {
    const p = sanitizeParsed(keywordParse("Yes, coming with my wife, we are both veg"));
    expect(p.people.map((x) => x.food)).toEqual(["vegetarian", "vegetarian"]);
  });
  it("'we are 3' sets party size but not everyone's food", () => {
    const p = sanitizeParsed(keywordParse("Yes coming, we are 3 in total, I eat non-veg"));
    expect(p.plus_ones).toBe(2);
    expect(p.people.map((x) => x.food)).toEqual(["non_vegetarian", null, null]);
  });
});

describe("reply cleanup and matching", () => {
  it("strips quoted history and signatures", () => {
    const t = "Yes coming with 1 guest\n\nThanks,\nNeha\n--\nNeha Shah | Acme\n\nOn Tue, 2 Dec 2026 at 10:00, Basil & Brass <x@y.com> wrote:\n> You're invited";
    expect(stripQuoted(t)).toBe("Yes coming with 1 guest\n\nThanks,\nNeha");
    expect(stripQuoted("No\n\nOn Tue, 2 Dec 2026 at 10:00 Basil <x@y.com>\nwrote:\n> hi")).toBe("No");
  });
  it("matches by thread, then by sender + [event_id], preferring the newest open run", () => {
    const ev = { event_id: "EV-01", event_name: "D", venue_capacity: 5, host_email: "h@x.com", reminder_gap_minutes: 1, rsvp_window_minutes: 5 };
    const gi = [{ guest_id: "G1", name: "A", email: "a@x.com", vip: false, row: 2 }];
    const oldRun = createRun(ev, gi, [], T0);
    const newRun = createRun(ev, gi, [], T0 + 1000);
    oldRun.guests[0].threadIds = ["t-old"];
    const runs = [newRun, oldRun];
    expect(matchMessage({ threadId: "t-old", from: "zzz@x.com", subject: "Re: hi" }, runs)).toEqual({ runId: oldRun.id, guestId: "G1" });
    expect(matchMessage({ threadId: "t-x", from: "a@x.com", subject: "Re: [EV-01] You're invited" }, runs)).toEqual({ runId: newRun.id, guestId: "G1" });
    expect(matchMessage({ threadId: "t-x", from: "b@x.com", subject: "Re: [EV-01] hi" }, runs)).toBeNull();
    expect(matchMessage({ threadId: "t-x", from: "a@x.com", subject: "hello" }, runs)).toBeNull();
  });
});
