// Runs every file in test-data/ through the same checks as POST /api/upload and compares with manifest.json.
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { checkFile, FileError, readWorkbook } from "@/lib/excel";
import { validateWorkbook } from "@/lib/validate";

const manifestPath = "test-data/manifest.json";
const manifest: { file: string; expect: "accepted" | "rejected"; guests?: number; warnings?: number; errors_match?: string[] }[] =
  existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : [];

function upload(file: string) {
  const bytes = new Uint8Array(readFileSync(`test-data/${file}`));
  const fileErrors = checkFile(file, bytes);
  if (fileErrors.length) return { errors: fileErrors, warnings: [], guests: 0 };
  try {
    const v = validateWorkbook(readWorkbook(bytes));
    return { errors: v.errors, warnings: v.warnings, guests: v.guests.length };
  } catch (e) {
    if (e instanceof FileError) return { errors: [e.message], warnings: [], guests: 0 };
    throw e;
  }
}

describe.skipIf(manifest.length === 0)("test-data files", () => {
  it.each(manifest.map((m) => [m.file, m] as const))("%s", (file, m) => {
    const r = upload(file);
    if (m.expect === "accepted") {
      expect(r.errors).toEqual([]);
      expect(r.guests).toBe(m.guests);
      expect(r.warnings.length).toBe(m.warnings ?? 0);
    } else {
      expect(r.errors.length).toBeGreaterThan(0);
      for (const s of m.errors_match ?? []) expect(r.errors.join("\n")).toContain(s);
    }
  });
});
