// Structural diff of two JSON values for the data viewer's Diff tool, and a line diff of their
// pretty-printed, key-sorted text.
import { childPath } from "../json-viewer";
import { type DiffLine, diffLines } from "../utils/diff";
import { sortKeys } from "../utils/json";
import { jsonText } from "../utils/json-exact";

export type JsonChangeKind = "added" | "removed" | "changed" | "type";

export interface JsonChange {
  /** Where, as a JSONPath into the first value (`$.items[3].name`); array items matched by id use their index in `b` for additions. */
  path: string;
  kind: JsonChangeKind;
  before?: unknown;
  after?: unknown;
}

export interface JsonDiff {
  changes: JsonChange[];
  /** Stopped at the cap: there are more changes. */
  truncated: boolean;
  /** Some arrays were matched by an id field (a heuristic) rather than by index. */
  matchedById: boolean;
}

export const MAX_JSON_CHANGES = 5_000;
const ID_KEYS = ["id", "_id", "key"] as const;
const MAX_DEPTH = 200;

type Kind = "null" | "array" | "object" | "string" | "number" | "boolean" | "other";
const kindOf = (v: unknown): Kind =>
  v === null
    ? "null"
    : Array.isArray(v)
      ? "array"
      : typeof v === "object"
        ? "object"
        : typeof v === "string"
          ? "string"
          : typeof v === "number"
            ? "number"
            : typeof v === "boolean"
              ? "boolean"
              : "other";

const isObject = (v: unknown): v is Record<string, unknown> => kindOf(v) === "object";

/**
 * Structural equality of two JSON values, with an explicit stack (deep values cannot overflow the
 * call stack) and object keys in any order, like the walk: used past the depth cap.
 */
function sameJson(a: unknown, b: unknown): boolean {
  const stack: [unknown, unknown][] = [[a, b]];
  while (stack.length) {
    const [x, y] = stack.pop()!;
    if (x === y) continue;
    const kx = kindOf(x);
    if (kx !== kindOf(y)) return false;
    if (kx === "array") {
      const ax = x as unknown[];
      const ay = y as unknown[];
      if (ax.length !== ay.length) return false;
      for (let i = 0; i < ax.length; i++) stack.push([ax[i], ay[i]]);
    } else if (kx === "object") {
      const ox = x as Record<string, unknown>;
      const oy = y as Record<string, unknown>;
      const keys = Object.keys(ox);
      if (keys.length !== Object.keys(oy).length) return false;
      for (const k of keys) {
        if (!Object.hasOwn(oy, k)) return false;
        stack.push([ox[k], oy[k]]);
      }
    } else if (!Object.is(x, y)) return false;
  }
  return true;
}

/** The id field every item of both arrays holds, with unique primitive values on each side, or null. */
function idKeyOf(a: unknown[], b: unknown[]): string | null {
  if (!a.length || !b.length) return null;
  for (const key of ID_KEYS) {
    const ok = [a, b].every((list) => {
      const seen = new Set<unknown>();
      for (const item of list) {
        if (!isObject(item) || !Object.hasOwn(item, key)) return false;
        const id = item[key];
        if (typeof id !== "string" && typeof id !== "number") return false;
        if (seen.has(id)) return false;
        seen.add(id);
      }
      return true;
    });
    if (ok) return key;
  }
  return null;
}

/**
 * The changes from `a` to `b`: keys and items added or removed, primitives changed, and values
 * whose JSON type changed (`type`, reported once without descending). Arrays whose items all hold
 * a unique `id`, `_id` or `key` are matched by it when `matchById` (a heuristic: a moved item is
 * not reported as changed), otherwise by index. Stops after `max` changes.
 */
export function diffJsonReport(a: unknown, b: unknown, opts: { matchById?: boolean; max?: number } = {}): JsonDiff {
  const matchById = opts.matchById ?? true;
  const max = opts.max ?? MAX_JSON_CHANGES;
  const changes: JsonChange[] = [];
  let truncated = false;
  let usedIds = false;

  const push = (change: JsonChange): boolean => {
    if (changes.length >= max) {
      truncated = true;
      return false;
    }
    changes.push(change);
    return true;
  };

  const walk = (x: unknown, y: unknown, path: string, depth: number): boolean => {
    const kx = kindOf(x);
    const ky = kindOf(y);
    if (kx !== ky) return push({ path, kind: "type", before: x, after: y });
    if (kx === "object") {
      if (depth > MAX_DEPTH) return sameJson(x, y) || push({ path, kind: "changed", before: x, after: y });
      const ox = x as Record<string, unknown>;
      const oy = y as Record<string, unknown>;
      for (const k of Object.keys(ox)) {
        if (!Object.hasOwn(oy, k)) {
          if (!push({ path: childPath(path, k), kind: "removed", before: ox[k] })) return false;
        } else if (!walk(ox[k], oy[k], childPath(path, k), depth + 1)) return false;
      }
      for (const k of Object.keys(oy))
        if (!Object.hasOwn(ox, k) && !push({ path: childPath(path, k), kind: "added", after: oy[k] })) return false;
      return true;
    }
    if (kx === "array") {
      const ax = x as unknown[];
      const ay = y as unknown[];
      if (depth > MAX_DEPTH) return sameJson(x, y) || push({ path, kind: "changed", before: x, after: y });
      const idKey = matchById ? idKeyOf(ax, ay) : null;
      if (idKey) {
        usedIds = true;
        const inB = new Map<unknown, number>();
        ay.forEach((item, i) => {
          inB.set((item as Record<string, unknown>)[idKey], i);
        });
        const inA = new Set<unknown>();
        for (let i = 0; i < ax.length; i++) {
          const id = (ax[i] as Record<string, unknown>)[idKey];
          inA.add(id);
          const j = inB.get(id);
          if (j === undefined) {
            if (!push({ path: childPath(path, i), kind: "removed", before: ax[i] })) return false;
          } else if (!walk(ax[i], ay[j], childPath(path, i), depth + 1)) return false;
        }
        for (let j = 0; j < ay.length; j++) {
          const id = (ay[j] as Record<string, unknown>)[idKey];
          if (!inA.has(id) && !push({ path: childPath(path, j), kind: "added", after: ay[j] })) return false;
        }
        return true;
      }
      const n = Math.min(ax.length, ay.length);
      for (let i = 0; i < n; i++) if (!walk(ax[i], ay[i], childPath(path, i), depth + 1)) return false;
      for (let i = n; i < ax.length; i++) if (!push({ path: childPath(path, i), kind: "removed", before: ax[i] })) return false;
      for (let j = n; j < ay.length; j++) if (!push({ path: childPath(path, j), kind: "added", after: ay[j] })) return false;
      return true;
    }
    if (Object.is(x, y) || (kx === "number" && x === y)) return true;
    return push({ path, kind: "changed", before: x, after: y });
  };

  walk(a, b, "$", 0);
  return { changes, truncated, matchedById: usedIds };
}

/** The changes from `a` to `b` (see `diffJsonReport`), up to `max` (5,000 by default). */
export function diffJson(a: unknown, b: unknown, opts: { matchById?: boolean; max?: number } = {}): JsonChange[] {
  return diffJsonReport(a, b, opts).changes;
}

/** Both values pretty-printed with sorted keys, then diffed line by line. */
export function diffJsonLines(a: unknown, b: unknown): DiffLine[] {
  const text = (v: unknown) => jsonText(sortKeys(v), 2) ?? "undefined";
  return diffLines(text(a), text(b));
}
