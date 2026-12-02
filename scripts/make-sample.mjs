// Generates public/BasilBrass_Input_Template.xlsx (example data only).
import * as XLSX from "xlsx";
import { writeFileSync } from "node:fs";

const wb = XLSX.utils.book_new();
const guests = [
  ["guest_id", "name", "email", "vip"],
  ["G001", "Asha Kulkarni", "asha@example.com", "yes"],
  ["G002", "Ravi Mehta", "ravi@example.com", "no"],
  ["G003", "Neha Shah", "neha@example.com", "no"],
  ["G004", "Vikram Joshi", "vikram@example.com", "yes"],
  ["G005", "Priya Desai", "priya@example.com", "no"],
];
const event = [
  ["event_id", "event_name", "venue_capacity", "host_email", "reminder_gap_minutes", "rsvp_window_minutes"],
  ["EV-01", "Annual Client Dinner", 60, "host@example.com", 15, 45],
];
const g = XLSX.utils.aoa_to_sheet(guests);
g["!cols"] = [{ wch: 10 }, { wch: 18 }, { wch: 24 }, { wch: 6 }];
const e = XLSX.utils.aoa_to_sheet(event);
e["!cols"] = [{ wch: 10 }, { wch: 24 }, { wch: 15 }, { wch: 20 }, { wch: 22 }, { wch: 20 }];
XLSX.utils.book_append_sheet(wb, g, "Guests");
XLSX.utils.book_append_sheet(wb, e, "Event");
writeFileSync(process.argv[2] ?? "public/BasilBrass_Input_Template.xlsx", XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
console.log("wrote template");
