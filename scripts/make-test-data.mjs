// Generates test-data/*.xlsx: one file per spec rule, plus expected results in test-data/manifest.json.
//   node scripts/make-test-data.mjs                      -> addresses at example.com (safe: no real inbox)
//   node scripts/make-test-data.mjs you@gmail.com        -> guests become you+g001@gmail.com etc. (your own test inbox)
import * as XLSX from "xlsx";
import { mkdirSync, writeFileSync } from "node:fs";

const OUT = "test-data";
mkdirSync(OUT, { recursive: true });

const base = process.argv[2];
const [bu, bd] = base ? base.split("@") : [null, null];
const mail = (tag) => (base ? `${bu}+${tag}@${bd}` : `${tag}@example.com`);
const HOST = base ? mail("host") : "host@example.com";

const NAMES = ["Asha Kulkarni", "Ravi Mehta", "Neha Shah", "Vikram Joshi", "Priya Desai", "Sameer Patil", "Kiran Rao", "Omar Sheikh", "Tara Iyer", "Arjun Nair"];
const GH = ["guest_id", "name", "email", "vip"];
const EH = ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"];
const guests = (n, vipEvery = 4) =>
  Array.from({ length: n }, (_, i) => {
    const id = `G${String(i + 1).padStart(3, "0")}`;
    return [id, i < NAMES.length ? NAMES[i] : `Guest ${i + 1}`, mail(id.toLowerCase()), (i + 1) % vipEvery === 0 ? "yes" : "no"];
  });
const event = (o = {}) => [o.event_id ?? "EV-01", o.event_name ?? "Annual Client Dinner", o.venue_capacity ?? 60, o.host_email ?? HOST, o.gap ?? 15, o.win ?? 45];

const manifest = [];
function book(file, sheets, expect, note) {
  const wb = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), name);
  writeFileSync(`${OUT}/${file}`, XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
  manifest.push({ file, ...expect, note });
}
const ok = (guests, warnings = 0) => ({ expect: "accepted", guests, warnings });
const bad = (...match) => ({ expect: "rejected", errors_match: match });

// ---------------- accepted ----------------
book("01_valid_sample.xlsx", { Guests: [GH, ...guests(5)], Event: [EH, event()] }, ok(5), "Clean list: 5 guests, G004 is VIP.");
book("02_valid_e2e_5min.xlsx", { Guests: [GH, ...guests(6, 5)], Event: [EH, event({ event_id: "EV-E2E", event_name: "Demo Dinner", venue_capacity: 4, gap: 1, win: 5 })] }, ok(6),
  "Demo run: capacity 4, 1-min reminders, 5-min window. G005 VIP. Reply: G001 yes+wife veg, G002 yes (no food), G003 maybe, G004 stop, G005 silent, G006 'we are 3' (waitlisted).");
book("03_valid_120_guests.xlsx", { Guests: [GH, ...guests(120, 10)], Event: [EH, event({ venue_capacity: 100 })] }, ok(120), "Large list: invites go out in batches of 10.");
book("04_valid_1_guest.xlsx", { Guests: [GH, ...guests(1)], Event: [EH, event({ venue_capacity: 1 })] }, ok(1), "Single guest, capacity 1.");
book("05_valid_messy_format.xlsx", {
  " GUESTS ": [[" Guest_ID ", "NAME", "Email ", "VIP", "Notes"], ["G001", "  Asha  ", " ASHA@Example.com ", "Y", "extra column"], [null, null, null, null, null], ["G002", "Ravi", mail("g002"), "1", ""], ["G003", "Neha", mail("g003"), "False", ""]],
  event: [EH.map((h) => h.toUpperCase()), ["EV-02", "Messy Dinner", "25", HOST.toUpperCase(), "10", "30"]],
  Notes: [["this extra sheet is ignored"]],
}, ok(3), "Header/sheet case, spaces, blank row, extra sheet + column, numbers stored as text, y/1/false VIP values.");
book("06_valid_capacity_smaller_than_party.xlsx", { Guests: [GH, ...guests(3)], Event: [EH, event({ venue_capacity: 2, gap: 1, win: 5 })] }, ok(3), "Capacity 2: a party of 3 cannot be seated (waitlisted), a later single guest still fits.");

// ---------------- accepted with warnings ----------------
book("07_warnings_all.xlsx", {
  Guests: [GH, ["G001", "Asha", mail("g001"), ""], ["G002", "Ravi", mail("g002"), "no"]],
  Event: [EH, event({ gap: 200, win: 150 }), event({ event_id: "EV-99" })],
}, ok(2, 4), "Blank VIP, reminder gap >= window, window > 120 min, two Event rows.");

// ---------------- rejected ----------------
book("10_invalid_email.xlsx", { Guests: [GH, ...guests(2), ["G003", "Neha", "neha@", "no"]], Event: [EH, event()] },
  bad('Guests row 4 (G003): "neha@" is not a valid email.'), "Bad email on row 4. Host gets the rejection email; no guest emails.");
book("11_duplicate_guest_id.xlsx", { Guests: [GH, ...guests(2), ["G001", "Copy", mail("copy"), "no"]], Event: [EH, event()] }, bad("duplicate guest_id"), "G001 twice.");
book("12_duplicate_email.xlsx", { Guests: [GH, ...guests(2), ["G003", "Copy", mail("g001").toUpperCase(), "no"]], Event: [EH, event()] }, bad("duplicate email"), "Same email (different case).");
book("13_missing_guests_sheet.xlsx", { Event: [EH, event()] }, bad('Sheet "Guests" is missing.'), "No Guests sheet.");
book("14_missing_event_sheet.xlsx", { Guests: [GH, ...guests(2)] }, bad('Sheet "Event" is missing.'), "No Event sheet (host cannot be emailed).");
book("15_missing_column.xlsx", { Guests: [["guest_id", "name", "vip"], ["G001", "Asha", "no"]], Event: [EH, event()] }, bad("column(s) missing: email"), "Guests sheet without the email column.");
book("16_empty_guest_list.xlsx", { Guests: [GH], Event: [EH, event()] }, bad("guest list is empty"), "Headers only.");
book("17_missing_guest_fields.xlsx", { Guests: [GH, ["", "Asha", mail("g001"), "no"], ["G002", "", mail("g002"), "no"], ["G003", "Neha", "", "no"]], Event: [EH, event()] },
  bad("guest_id is missing", "name is missing", "email is missing"), "One row each missing guest_id, name, email.");
book("18_no_event_row.xlsx", { Guests: [GH, ...guests(2)], Event: [EH] }, bad("no event row"), "Event sheet with headers only.");
book("19_missing_event_id.xlsx", { Guests: [GH, ...guests(2)], Event: [EH, event({ event_id: "" })] }, bad("event_id is missing"), "Subject will use [UNKNOWN].");
book("20_bad_host_email.xlsx", { Guests: [GH, ...guests(2)], Event: [EH, event({ host_email: "host-at-example" })] }, bad("host_email"), "Invalid host_email (host cannot be notified).");
book("21_bad_capacity.xlsx", { Guests: [GH, ...guests(2)], Event: [EH, event({ venue_capacity: "2.5" })] }, bad("venue_capacity"), "Capacity not a whole number.");
book("22_bad_minutes.xlsx", { Guests: [GH, ...guests(2)], Event: [EH, event({ gap: 0, win: "abc" })] }, bad("reminder_gap_minutes", "rsvp_window_minutes"), "Zero / non-numeric minutes.");

writeFileSync(`${OUT}/23_corrupt.xlsx`, "PK\x03\x04 this is not really a workbook");
manifest.push({ file: "23_corrupt.xlsx", expect: "rejected", errors_match: ["corrupt"], note: "Looks like a zip, isn't one." });
writeFileSync(`${OUT}/24_not_excel.csv`, "guest_id,name,email,vip\nG001,Asha,asha@example.com,no\n");
manifest.push({ file: "24_not_excel.csv", expect: "rejected", errors_match: ["not an .xlsx"], note: "Wrong file type." });
writeFileSync(`${OUT}/25_empty_file.xlsx`, "");
manifest.push({ file: "25_empty_file.xlsx", expect: "rejected", errors_match: ["empty"], note: "0-byte file." });
writeFileSync(`${OUT}/26_too_large.xlsx`, Buffer.alloc(5 * 1024 * 1024 + 10, 1));
manifest.push({ file: "26_too_large.xlsx", expect: "rejected", errors_match: ["5 MB"], note: "Over 5 MB (not committed to git)." });

writeFileSync(`${OUT}/manifest.json`, JSON.stringify(manifest, null, 2));
console.log(`wrote ${manifest.length} files to ${OUT}/ (${base ? "addresses based on " + base : "example.com addresses"})`);
