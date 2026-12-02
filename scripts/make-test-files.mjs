// node scripts/make-test-files.mjs <outDir> <gmail-user> <domain>  -> e2e.xlsx + invalid.xlsx + notexcel.xlsx
import * as XLSX from "xlsx";
import { writeFileSync } from "node:fs";
const [out, user, domain] = process.argv.slice(2);
const a = (tag) => `${user}+${tag}@${domain}`;
const H = ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"];
function save(name, guests, event) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(guests), "Guests");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(event), "Event");
  writeFileSync(`${out}/${name}`, XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
}
save("e2e.xlsx", [
  ["guest_id", "name", "email", "vip"],
  ["G001", "Asha", a("bbg1"), "no"],
  ["G002", "Ravi", a("bbg2"), "no"],
  ["G003", "Neha", a("bbg3"), "no"],
  ["G004", "Priya", a("bbg4"), "no"],
  ["G005", "Vikram", a("bbg5"), "yes"],
  ["G006", "Kiran", a("bbg6"), ""],
], [H, ["EV-T1", "Test Dinner", 4, a("bbhost"), 1, 5]]);
save("invalid.xlsx", [
  ["guest_id", "name", "email", "vip"],
  ["G001", "Asha", a("bbg1"), "no"],
  ["G002", "Ravi", a("bbg2"), "no"],
  ["G003", "Neha", "neha@", "no"],
], [H, ["EV-BAD", "Bad List", 10, a("bbhost"), 1, 5]]);
writeFileSync(`${out}/notexcel.xlsx`, "this is not a zip file");
console.log("ok");
