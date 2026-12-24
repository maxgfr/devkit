// Numbers a JSON document writes but JavaScript cannot hold: a 64-bit id such as 12345678901234567890 becomes
// 12345678901234567000, and 1e400 Infinity. The parsed value stays a plain value; the text of these numbers is
// remembered next to it, so what is shown, copied and downloaded is what the document says.

/** Object or array → key → the number as written, for the numbers that changed. */
const written = new WeakMap<object, Map<string, string>>();
/** Most documents have none: nothing to look for then. */
let some = false;

// Sixteen digits or more, or a three-digit exponent: below that a double gives the same number back.
const MAY_CHANGE = /(?:\d\.?){16}|\d[eE][+-]?\d{3}/;

/** The significant digits and the exponent: the same for `1.50`, `15e-1` and `1.5`. */
function significant(number: string): string {
  const m = /^-?(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(number);
  if (!m) return number;
  const digits = `${m[1]}${m[2] ?? ""}`.replace(/^0+/, "");
  const kept = digits.replace(/0+$/, "");
  if (!kept) return "0";
  return `${kept}e${Number(m[3] ?? 0) - (m[2]?.length ?? 0) + digits.length - kept.length}`;
}

/** `JSON.parse`, remembering the numbers that a double changes. Throws like it. */
export function parseExact(text: string): unknown {
  if (!MAY_CHANGE.test(text)) return JSON.parse(text);
  // The reviver gets the source text of each number: Chrome 114.
  const remember = function (this: object, key: string, value: unknown, context?: { source?: string }) {
    const source = context?.source;
    if (typeof value !== "number" || source === undefined || significant(source) === significant(String(value))) return value;
    const known = written.get(this) ?? new Map<string, string>();
    known.set(key, source);
    written.set(this, known);
    some = true;
    return value;
  };
  return JSON.parse(text, remember as (this: unknown, key: string, value: unknown) => unknown);
}

/** The number at `holder[key]` as the document writes it, when JavaScript changed it. */
export function writtenNumber(holder: unknown, key: string | number): string | undefined {
  return holder !== null && typeof holder === "object" ? written.get(holder)?.get(String(key)) : undefined;
}

/** The text of a document that is only a number, when JavaScript changes it: no object holds that one. */
export function writtenDocument(text: string, value: unknown): string | undefined {
  const source = text.trim();
  return typeof value === "number" && significant(source) !== significant(String(value)) ? source : undefined;
}

/** For a copy of `from` with the same keys (sorted, filtered): keeps what is known of its numbers. */
export function keepWritten<T extends object>(from: object, to: T): T {
  const known = written.get(from);
  if (known) written.set(to, known);
  return to;
}

/** Whether a value from `parseExact` holds a number that JavaScript changed. */
export function hasWritten(value: unknown): boolean {
  if (!some) return false;
  const stack = [value];
  while (stack.length) {
    const v = stack.pop();
    if (v === null || typeof v !== "object") continue;
    if (written.has(v)) return true;
    for (const x of Object.values(v)) if (x !== null && typeof x === "object") stack.push(x);
  }
  return false;
}

/** `JSON.stringify`, with the numbers as the document writes them. `document` is what `writtenDocument` gave for it. */
export function jsonText(value: unknown, indent?: number, document?: string): string | undefined {
  if (document !== undefined) return document;
  const { rawJSON } = JSON as unknown as { rawJSON?: (text: string) => unknown };
  if (!rawJSON) return JSON.stringify(value, null, indent);
  const replacer = function (this: object, key: string, v: unknown) {
    const text = typeof v === "number" ? written.get(this)?.get(key) : undefined;
    return text === undefined ? v : rawJSON(text);
  };
  return JSON.stringify(value, replacer, indent);
}
