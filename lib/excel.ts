import * as XLSX from "xlsx";

export const MAX_BYTES = 5 * 1024 * 1024;

export interface SheetTable {
  /** lower-cased, trimmed header names */
  headers: string[];
  /** data rows with their 1-based Excel row number; fully blank rows removed */
  rows: { rowNum: number; values: Record<string, string> }[];
}

export interface Workbook {
  sheets: Record<string, SheetTable>; // keyed by lower-cased sheet name
}

export class FileError extends Error {}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString();
  return String(v).replace(/ /g, " ").trim();
}

/** Checks the upload envelope (name, size, zip signature). Returns a list of errors. */
export function checkFile(name: string | undefined, bytes: Uint8Array | null): string[] {
  if (!bytes || !name) return ["No file uploaded. Send the guest list as multipart field \"file\"."];
  const errs: string[] = [];
  if (!/\.xlsx$/i.test(name.trim())) errs.push(`File "${name}" is not an .xlsx file. Please upload an Excel .xlsx workbook.`);
  if (bytes.length === 0) errs.push("The uploaded file is empty.");
  if (bytes.length > MAX_BYTES) errs.push(`File is ${(bytes.length / 1048576).toFixed(1)} MB; the limit is 5 MB.`);
  if (errs.length) return errs;
  // xlsx files are zip archives: "PK\x03\x04"
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04)) {
    errs.push("The file is corrupt or not a real .xlsx workbook (it could not be opened).");
  }
  return errs;
}

export function readWorkbook(bytes: Uint8Array): Workbook {
  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(bytes, { type: "array", cellDates: false, dense: false });
  } catch {
    throw new FileError("The file is corrupt or not a real .xlsx workbook (it could not be opened).");
  }
  if (!wb || !wb.SheetNames || wb.SheetNames.length === 0) {
    throw new FileError("The workbook has no sheets.");
  }
  const sheets: Record<string, SheetTable> = {};
  for (const name of wb.SheetNames) {
    const key = name.trim().toLowerCase();
    if (sheets[key]) continue; // first sheet with a given name wins
    const ws = wb.Sheets[name];
    const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: true, defval: "", blankrows: true });
    const startRow = ws["!ref"] ? XLSX.utils.decode_range(ws["!ref"]).s.r : 0;
    // header = first non-blank row
    let h = 0;
    while (h < grid.length && (grid[h] as unknown[]).every((c) => cellText(c) === "")) h++;
    if (h >= grid.length) {
      sheets[key] = { headers: [], rows: [] };
      continue;
    }
    const headers = (grid[h] as unknown[]).map((c) => cellText(c).toLowerCase().replace(/\s+/g, "_"));
    const rows: SheetTable["rows"] = [];
    for (let r = h + 1; r < grid.length; r++) {
      const cells = grid[r] as unknown[];
      if (!cells || cells.every((c) => cellText(c) === "")) continue;
      const values: Record<string, string> = {};
      headers.forEach((hd, i) => {
        if (hd && !(hd in values)) values[hd] = cellText(cells[i]);
      });
      rows.push({ rowNum: r + 1 + startRow, values });
    }
    sheets[key] = { headers, rows };
  }
  return { sheets };
}
