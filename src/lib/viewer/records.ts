// An array of objects (an API's list, query results) seen as a table: one row per item, one column per key.
import { jsonText, writtenNumber } from "../utils/json-exact";

export interface Records {
  columns: string[];
  /** Cell text per row: strings as they are, other values as compact JSON, missing keys empty. */
  rows: string[][];
  /** The item behind each row. */
  values: unknown[];
}

/** Share of items that must be plain objects for the array to read as records. */
export const RECORDS_MIN_SHARE = 0.8;
export const MAX_RECORD_COLUMNS = 200;
export const MAX_RECORD_ROWS = 100_000;
/** Longest cell text kept (nested values can be large). */
export const MAX_CELL_CHARS = 2_000;

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function cellText(v: unknown): string {
  if (v === undefined) return "";
  if (typeof v === "string") return v;
  let s: string;
  try {
    s = jsonText(v) ?? String(v);
  } catch {
    s = String(v);
  }
  return s.length > MAX_CELL_CHARS ? `${s.slice(0, MAX_CELL_CHARS)}…` : s;
}

/**
 * The value as records, or null when it is not an array (of at least one item) whose items are
 * mostly (≥ 80 %) plain objects. Columns are the union of keys in first-seen order (up to 200);
 * an item that is not an object gets its value in a `(value)` column. Rows stop at 100,000.
 */
export function recordsOf(value: unknown): Records | null {
  if (!Array.isArray(value) || !value.length) return null;
  const items = value.length > MAX_RECORD_ROWS ? value.slice(0, MAX_RECORD_ROWS) : value;
  let objects = 0;
  for (const item of items) if (isPlainObject(item)) objects++;
  if (objects / items.length < RECORDS_MIN_SHARE) return null;
  const seen = new Set<string>();
  const columns: string[] = [];
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    for (const key of Object.keys(item)) {
      if (seen.has(key)) continue;
      seen.add(key);
      if (columns.length < MAX_RECORD_COLUMNS) columns.push(key);
    }
    if (columns.length >= MAX_RECORD_COLUMNS) break;
  }
  const keys = columns.length;
  if (objects < items.length) {
    // A key may already be named `(value)`: the column takes the first free name.
    let name = "(value)";
    for (let n = 2; seen.has(name); n++) name = `(value) ${n}`;
    columns.push(name);
  }
  const rows = items.map((item) =>
    columns.map((c, i) =>
      isPlainObject(item)
        ? i < keys && Object.hasOwn(item, c)
          ? (writtenNumber(item, c) ?? cellText(item[c]))
          : ""
        : i < keys
          ? ""
          : cellText(item),
    ),
  );
  return { columns, rows, values: items };
}
