import { keepWritten, parseExact, writtenDocument, writtenNumber } from "./json-exact";
import { inferShape, shapeToTypeScript } from "./schema";

export interface JsonResult {
  ok: boolean;
  value?: unknown;
  /** The number the document writes, when it is only that and JavaScript changes it. */
  written?: string;
  error?: string;
  line?: number;
  column?: number;
}

/**
 * Where JSON.parse failed in `text`, from its error message. V8 gives "at position N" for some
 * errors and only a quoted excerpt for others (`Unexpected token '}', ..."a": }" is not valid JSON`).
 */
export function jsonErrorPosition(text: string, message: string): number | null {
  const pos = /position (\d+)/.exec(message);
  if (pos) return Number(pos[1]);
  if (/Unexpected end of JSON input/.test(message)) return text.length;
  const m = /Unexpected token '(.+?)', (?:\.\.\.)?"([\s\S]*?)"(?:\.\.\.)? is not valid JSON/.exec(message);
  if (!m) return null;
  const [, token, excerpt] = m as unknown as [string, string, string];
  const at = text.indexOf(excerpt);
  if (at < 0) return null;
  const offset = excerpt.indexOf(token, Math.max(0, Math.floor(excerpt.length / 2) - token.length));
  return at + (offset >= 0 ? offset : excerpt.lastIndexOf(token));
}

export function lineColumn(text: string, position: number): { line: number; column: number } {
  const before = text.slice(0, position).split("\n");
  return { line: before.length, column: before[before.length - 1]!.length + 1 };
}

/** The parsed value, or where it fails. Write it with `jsonText`: long numbers keep the digits of the document. */
export function parseJson(text: string): JsonResult {
  try {
    const value = parseExact(text);
    const written = writtenDocument(text, value);
    return written === undefined ? { ok: true, value } : { ok: true, value, written };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const lc = /line (\d+) column (\d+)/.exec(message);
    if (lc) return { ok: false, error: message, line: Number(lc[1]), column: Number(lc[2]) };
    const pos = jsonErrorPosition(text, message);
    return pos === null ? { ok: false, error: message } : { ok: false, error: message, ...lineColumn(text, pos) };
  }
}

export function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return keepWritten(value, value.map(sortKeys));
  if (value && typeof value === "object")
    return keepWritten(
      value,
      Object.fromEntries(
        Object.keys(value as object)
          .sort()
          .map((k) => [k, sortKeys((value as Record<string, unknown>)[k])]),
      ),
    );
  return value;
}

/** TypeScript types describing a JSON value (handy for API responses): array items merged, see ./schema. */
export function toTypeScript(value: unknown, name = "Root"): string {
  return shapeToTypeScript(inferShape(value), name);
}

/** Every leaf as `path = value`, e.g. `$.items[0].id = 42`. */
export function jsonPaths(value: unknown, prefix = "$", written?: string): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => jsonPaths(v, `${prefix}[${i}]`, writtenNumber(value, i)));
  if (value && typeof value === "object")
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
      jsonPaths(v, /^[a-zA-Z_$][\w$]*$/.test(k) ? `${prefix}.${k}` : `${prefix}[${JSON.stringify(k)}]`, writtenNumber(value, k)),
    );
  return [`${prefix} = ${written ?? JSON.stringify(value)}`];
}
