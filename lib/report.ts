import { FOOD_LABEL, FOOD_ORDER, type FinalEntry, type Food, type Guest, type Person } from "./types";
import { provisionalStatus } from "./rules";

export interface SeatedPerson extends Person {
  food: Food;
  defaulted: boolean;
}

/** Every seated person with no food preference = vegetarian, marked defaulted. */
export function resolvePeople(g: Guest): SeatedPerson[] {
  const people = g.people.length ? g.people : [{ who: "guest" as const, food: null, allergies: [] }];
  const want = 1 + g.plusOnes;
  const list: Person[] = [...people];
  while (list.length < want) list.push({ who: "plus_one", food: null, allergies: [] });
  return list.slice(0, want).map((p) => ({
    ...p,
    food: p.food ?? "vegetarian",
    defaulted: p.food == null,
  }));
}

export interface Dietary {
  food: { label: string; count: number }[];
  allergies: { label: string; count: number }[];
  defaulted: number;
}

export function allergyLabel(a: string): string {
  const t = a.trim().toLowerCase().replace(/\s+allergy$/, "");
  return t.charAt(0).toUpperCase() + t.slice(1) + " allergy";
}

/** Only seated (ATTENDING) parties count. Food and allergies are counted separately. */
export function dietary(guests: Guest[], final: Record<string, FinalEntry>): Dietary {
  const foods = new Map<Food, number>();
  const allergies = new Map<string, number>();
  let defaulted = 0;
  for (const g of guests) {
    if (final[g.guest_id]?.status !== "ATTENDING") continue;
    for (const p of resolvePeople(g)) {
      foods.set(p.food, (foods.get(p.food) ?? 0) + 1);
      if (p.defaulted) defaulted++;
      for (const a of p.allergies) {
        const l = allergyLabel(a);
        allergies.set(l, (allergies.get(l) ?? 0) + 1);
      }
    }
  }
  return {
    food: FOOD_ORDER.filter((f) => foods.get(f)).map((f) => ({ label: FOOD_LABEL[f], count: foods.get(f)! })),
    allergies: [...allergies.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([label, count]) => ({ label, count })),
    defaulted,
  };
}

/** The exact final-headcount email body. Guests in original file order. */
export function buildReport(guests: Guest[], final: Record<string, FinalEntry>): string {
  const lines: string[] = [];
  let total = 0;
  for (const g of guests) {
    const e = final[g.guest_id] ?? { status: "NO_REPLY", seats: 0 };
    const seats = e.status === "ATTENDING" ? e.seats : 0;
    total += seats;
    lines.push(`${g.guest_id} | ${e.status} | ${seats}`);
  }
  const d = dietary(guests, final);
  const diet = [...d.food, ...d.allergies].map((x) => `${x.label}: ${x.count}`);
  return [...lines, "", `Total headcount: ${total}`, "", "Dietary requirements:", ...(diet.length ? diet : ["None"])].join("\n");
}

function csvCell(v: string | number | boolean): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function maskEmail(e: string): string {
  const [user, domain] = e.split("@");
  if (!domain) return "***";
  const keep = user.length <= 2 ? user.slice(0, 1) : user.slice(0, 2);
  return `${keep}***@${domain}`;
}

export function buildCsv(guests: Guest[], final: Record<string, FinalEntry> | null): string {
  const rows = [["guest_id", "name", "email", "vip", "status", "seats", "food", "allergies", "defaulted_veg"].join(",")];
  for (const g of guests) {
    const status = final ? final[g.guest_id]?.status ?? "NO_REPLY" : provisionalStatus(g);
    const counted = final ? status === "ATTENDING" : g.response === "attending" && !g.optedOut;
    const seats = final ? final[g.guest_id]?.seats ?? 0 : counted ? 1 + g.plusOnes : 0;
    const people = counted ? resolvePeople(g) : [];
    const food = people.map((p) => p.food).join(";");
    const allergies = Array.from(new Set(people.flatMap((p) => p.allergies))).join(";");
    const defaulted = people.filter((p) => p.defaulted).length;
    rows.push(
      [g.guest_id, g.name, maskEmail(g.email), g.vip ? "yes" : "no", status, seats, food, allergies, defaulted]
        .map(csvCell)
        .join(","),
    );
  }
  return rows.join("\n") + "\n";
}
