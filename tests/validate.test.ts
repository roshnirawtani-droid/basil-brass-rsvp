import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { checkFile, readWorkbook } from "@/lib/excel";
import { validateWorkbook } from "@/lib/validate";

type Rows = (string | number | null)[][];
function book(sheets: Record<string, Rows>): Uint8Array {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  return new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }));
}
const EVENT_H = ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"];
const EVENT: Rows = [EVENT_H, ["EV-01", "Annual Client Dinner", 60, "host@example.com", 15, 45]];
const GUESTS: Rows = [
  ["guest_id", "name", "email", "vip"],
  ["G001", "Asha", "asha@example.com", "yes"],
  ["G002", "Ravi", "RAVI@Example.com ", "no"],
];
const run = (s: Record<string, Rows>) => validateWorkbook(readWorkbook(book(s)));

describe("file checks", () => {
  it("rejects missing, wrong type, oversize and corrupt files", () => {
    expect(checkFile(undefined, null)[0]).toMatch(/No file/);
    expect(checkFile("list.csv", new Uint8Array([1]))[0]).toMatch(/not an \.xlsx/);
    expect(checkFile("a.xlsx", new Uint8Array(6 * 1024 * 1024))[0]).toMatch(/5 MB/);
    expect(checkFile("a.xlsx", new Uint8Array([1, 2, 3, 4, 5]))[0]).toMatch(/corrupt/);
    expect(checkFile("a.xlsx", new Uint8Array(0))[0]).toMatch(/empty/);
  });
});

describe("validation", () => {
  it("accepts a good file, lower-cases emails, parses VIP", () => {
    const r = run({ Guests: GUESTS, Event: EVENT });
    expect(r.errors).toEqual([]);
    expect(r.guests.map((g) => [g.email, g.vip])).toEqual([["asha@example.com", true], ["ravi@example.com", false]]);
    expect(r.event?.venue_capacity).toBe(60);
  });
  it("is case-insensitive for sheet names and headers, trims, ignores blank rows, numbers as text", () => {
    const r = run({
      GUESTS: [[" Guest_ID ", "NAME", "Email", "VIP", "notes"], ["G1", " Asha ", "a@x.com", "Y", "extra"], [null, null, null, null], ["G2", "B", "b@x.com", "0"]],
      event: [EVENT_H.map((h) => h.toUpperCase()), ["EV-9", "X", "10", "H@X.COM", "5", "30"]],
      Other: [["anything"]],
    });
    expect(r.errors).toEqual([]);
    expect(r.guests.length).toBe(2);
    expect(r.guests[0].name).toBe("Asha");
    expect(r.event?.reminder_gap_minutes).toBe(5);
  });
  it("gives specific errors with row numbers", () => {
    const r = run({
      Guests: [
        ["guest_id", "name", "email", "vip"],
        ["G001", "Asha", "asha@example.com", "yes"],
        ["G002", "", "b@x.com", "no"],
        ["G003", "Neha", "neha@", "no"],
        ["G001", "Dup", "asha@example.com", "no"],
      ],
      Event: EVENT,
    });
    expect(r.errors).toContain('Guests row 4 (G003): "neha@" is not a valid email.');
    expect(r.errors).toContain("Guests row 3 (G002): name is missing.");
    expect(r.errors.some((e) => /row 5 \(G001\): duplicate guest_id/.test(e))).toBe(true);
    expect(r.errors.some((e) => /row 5 \(G001\): duplicate email/.test(e))).toBe(true);
    expect(r.guests).toEqual([]);
  });
  it("rejects missing sheets, columns, empty list and bad event values", () => {
    expect(run({ Event: EVENT }).errors).toContain('Sheet "Guests" is missing.');
    expect(run({ Guests: GUESTS }).errors).toContain('Sheet "Event" is missing.');
    expect(run({ Guests: [["guest_id", "name", "vip"], ["G1", "A", "no"]], Event: EVENT }).errors[0]).toMatch(/column\(s\) missing: email/);
    expect(run({ Guests: [["guest_id", "name", "email", "vip"]], Event: EVENT }).errors[0]).toMatch(/empty/);
    const bad = run({ Guests: GUESTS, Event: [EVENT_H, ["", "X", "2.5", "nope", "0", "-1"]] });
    expect(bad.errors.join("\n")).toMatch(/event_id is missing/);
    expect(bad.errors.join("\n")).toMatch(/host_email "nope" is not a valid email/);
    expect(bad.errors.join("\n")).toMatch(/venue_capacity "2.5" must be a positive whole number/);
    expect(bad.errors.join("\n")).toMatch(/reminder_gap_minutes "0" must be a positive number/);
    expect(bad.errors.join("\n")).toMatch(/rsvp_window_minutes "-1" must be a positive number/);
    expect(run({ Guests: GUESTS, Event: [EVENT_H] }).errors).toContain("Event sheet: no event row found.");
  });
  it("keeps the host email for the rejection notice", () => {
    const r = run({ Guests: [["guest_id", "name", "email", "vip"]], Event: EVENT });
    expect(r.hostEmail).toBe("host@example.com");
    expect(r.eventId).toBe("EV-01");
  });
  it("warns but accepts: blank VIP, gap >= window, window > 120, extra event rows", () => {
    const r = run({
      Guests: [["guest_id", "name", "email", "vip"], ["G1", "A", "a@x.com", ""]],
      Event: [EVENT_H, ["EV-1", "X", 10, "h@x.com", 200, 150], ["EV-2", "Y", 5, "h@x.com", 1, 1]],
    });
    expect(r.errors).toEqual([]);
    expect(r.warnings.length).toBe(4);
  });
  it("handles 120 guests", () => {
    const rows: Rows = [["guest_id", "name", "email", "vip"]];
    for (let i = 1; i <= 120; i++) rows.push([`G${i}`, `Guest ${i}`, `g${i}@x.com`, i % 10 === 0 ? "yes" : "no"]);
    const r = run({ Guests: rows, Event: EVENT });
    expect(r.errors).toEqual([]);
    expect(r.guests.length).toBe(120);
  });
});
