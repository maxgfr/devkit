// The shape of a JSON value (API responses, data documents), inferred from samples: array items
// are merged, so fields missing from some items become optional, mixed types become unions and
// null makes a type nullable. Emitted as TypeScript, Zod (v4) or JSON Schema (draft 2020-12).
import { setOwn } from "./own";

export type StringFormat = "date-time" | "date" | "email" | "uri" | "uuid";

export interface ShapeField {
  key: string;
  shape: Shape;
  /** Missing from some of the merged objects. */
  optional: boolean;
}

export type Shape =
  | { kind: "unknown" }
  | { kind: "null" }
  | { kind: "boolean" }
  /** `integer` when every sampled number was a safe integer (Zod 4's `.int()` rejects larger ones). */
  | { kind: "number"; integer: boolean }
  /** `format` when every sampled string matched it. */
  | { kind: "string"; format?: StringFormat }
  /** `items` is null for arrays that were always empty. */
  | { kind: "array"; items: Shape | null }
  | { kind: "object"; fields: ShapeField[] }
  /** Two or more members, at most one per kind, never `unknown` or another union; a `null` member makes it nullable. */
  | { kind: "union"; options: Shape[] };

type ObjectShape = Extract<Shape, { kind: "object" }>;

const UNKNOWN: Shape = { kind: "unknown" };

/** Longer strings are never given a format: the checks stay cheap on huge values. */
const MAX_FORMAT_LENGTH = 2048;

const DATE_TIME = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Zod 4's email local part: dot-separated runs, the last character not an apostrophe.
const EMAIL_LOCAL = /^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]$/;
const DOMAIN_LABEL = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const TLD = /^[A-Za-z]{2,}$/;
const HTTP_URL = /^https?:\/\/[^\s/?#]+[^\s]*$/i;

/** A real calendar date (no 2023-02-30). */
const validDate = (ymd: string) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd;
};

const isEmail = (s: string) => {
  const at = s.indexOf("@");
  if (at <= 0 || at !== s.lastIndexOf("@")) return false;
  const labels = s.slice(at + 1).split(".");
  return (
    EMAIL_LOCAL.test(s.slice(0, at)) &&
    labels.length >= 2 &&
    labels.slice(0, -1).every((l) => DOMAIN_LABEL.test(l)) &&
    TLD.test(labels[labels.length - 1]!)
  );
};

const isHttpUrl = (s: string) => {
  if (!HTTP_URL.test(s)) return false;
  try {
    return Boolean(new URL(s).host);
  } catch {
    return false;
  }
};

/** The format a string has, if any (heuristic: what Zod and JSON Schema validators accept). */
export function stringFormat(s: string): StringFormat | undefined {
  if (s.length < 5 || s.length > MAX_FORMAT_LENGTH) return undefined;
  const dt = DATE_TIME.exec(s);
  if (dt) return validDate(dt[1]!) ? "date-time" : undefined;
  if (DATE.test(s)) return validDate(s) ? "date" : undefined;
  if (s.length === 36 && UUID.test(s)) return "uuid";
  if (isHttpUrl(s)) return "uri";
  if (isEmail(s)) return "email";
  return undefined;
}

const membersOf = (s: Shape): Shape[] => (s.kind === "union" ? s.options : [s]);

function mergeSame(a: Shape, b: Shape): Shape {
  if (a.kind === "number" && b.kind === "number") return { kind: "number", integer: a.integer && b.integer };
  if (a.kind === "string" && b.kind === "string") return a.format && a.format === b.format ? a : { kind: "string" };
  if (a.kind === "array" && b.kind === "array")
    return { kind: "array", items: a.items && b.items ? mergeShapes(a.items, b.items) : (a.items ?? b.items) };
  if (a.kind === "object" && b.kind === "object") {
    const other = new Map(b.fields.map((f) => [f.key, f]));
    const fields: ShapeField[] = a.fields.map((f) => {
      const g = other.get(f.key);
      return g ? { key: f.key, shape: mergeShapes(f.shape, g.shape), optional: f.optional || g.optional } : { ...f, optional: true };
    });
    const mine = new Set(a.fields.map((f) => f.key));
    for (const g of b.fields) if (!mine.has(g.key)) fields.push({ ...g, optional: true });
    return { kind: "object", fields };
  }
  return a;
}

/** The shape that covers both: unknown absorbs everything, same kinds merge, other kinds make a union. */
export function mergeShapes(a: Shape, b: Shape): Shape {
  if (a.kind === "unknown" || b.kind === "unknown") return UNKNOWN;
  const members = [...membersOf(a)];
  for (const m of membersOf(b)) {
    const i = members.findIndex((x) => x.kind === m.kind);
    if (i < 0) members.push(m);
    else members[i] = mergeSame(members[i]!, m);
  }
  return members.length === 1 ? members[0]! : { kind: "union", options: members };
}

/** The shape of a JSON value. Only the first `maxItems` items of each array are sampled; values deeper than `maxDepth` are unknown. */
export function inferShape(value: unknown, opts: { maxItems?: number; maxDepth?: number } = {}): Shape {
  const maxItems = opts.maxItems ?? 1000;
  const maxDepth = opts.maxDepth ?? 32;
  const infer = (v: unknown, depth: number): Shape => {
    if (depth > maxDepth) return UNKNOWN;
    if (v === null) return { kind: "null" };
    if (typeof v === "boolean") return { kind: "boolean" };
    if (typeof v === "number") return { kind: "number", integer: Number.isSafeInteger(v) };
    if (typeof v === "string") {
      const format = stringFormat(v);
      return format ? { kind: "string", format } : { kind: "string" };
    }
    if (Array.isArray(v)) {
      let items: Shape | null = null;
      const n = Math.min(v.length, maxItems);
      for (let i = 0; i < n; i++) {
        const s = infer(v[i], depth + 1);
        items = items ? mergeShapes(items, s) : s;
      }
      return { kind: "array", items };
    }
    if (typeof v === "object")
      return {
        kind: "object",
        fields: Object.entries(v as Record<string, unknown>).map(([key, x]) => ({ key, shape: infer(x, depth + 1), optional: false })),
      };
    return UNKNOWN;
  };
  return infer(value, 0);
}

/* Naming */

const pascal = (s: string) =>
  s
    .replace(/(^|[^a-zA-Z0-9]+)([a-zA-Z0-9])/g, (_, __, c: string) => c.toUpperCase())
    .replace(/[^a-zA-Z0-9]/g, "")
    .replace(/^\d/, "_$&") || "Item";

/** `items` → `item`, `categories` → `category`, anything else → `<name>Item`. */
const singular = (s: string) => (/ies$/i.test(s) ? `${s.slice(0, -3)}y` : /[^siu]s$/i.test(s) ? s.slice(0, -1) : `${s}Item`);

const camel = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/**
 * Names a generated type must not take: globals and built-in types it would shadow in the module
 * (`interface Date` hides the real Date), TypeScript's utility types, and keywords.
 */
const RESERVED_NAMES = new Set(
  [
    // ECMAScript globals
    "Array ArrayBuffer Atomics BigInt BigInt64Array BigUint64Array Boolean DataView Date Error EvalError FinalizationRegistry",
    "Float32Array Float64Array Function Generator Infinity Int8Array Int16Array Int32Array Intl Iterator JSON Map Math NaN",
    "Number Object Promise Proxy RangeError ReferenceError Reflect RegExp Set SharedArrayBuffer String Symbol SyntaxError",
    "TypeError URIError Uint8Array Uint8ClampedArray Uint16Array Uint32Array WeakMap WeakRef WeakSet",
    // Web and DOM globals
    "AbortController AbortSignal Attr Audio Blob Comment Crypto CustomEvent Document Element Event EventTarget File FileList",
    "FormData Headers History Image Location Navigator Node NodeList Notification Option Performance Range Request Response",
    "Selection Storage Text TextDecoder TextEncoder URL URLSearchParams WebSocket Window Worker",
    // TypeScript utility and built-in types
    "Awaited Capitalize ConstructorParameters Exclude Extract InstanceType Lowercase NoInfer NonNullable Omit OmitThisParameter",
    "Parameters Partial PromiseLike Readonly ReadonlyArray Record Required ReturnType ThisParameterType ThisType Uncapitalize",
    "Uppercase ArrayLike Iterable IterableIterator PropertyKey",
    // Keywords and reserved words (lowercase, should a caller pass one as the root name)
    "any as asserts async await bigint boolean break case catch class const continue debugger declare default delete do else",
    "enum export extends false finally for from function get global if implements import in infer instanceof interface is",
    "keyof let module namespace never new null number object of package private protected public readonly require return",
    "satisfies set static string super switch symbol this throw true try type typeof undefined unique unknown var void while",
    "with yield z",
  ]
    .join(" ")
    .split(" "),
);

/** `name`, or `name` suffixed when it is a global, a built-in type or a keyword: `Date` → `DateItem`. */
const safeName = (name: string) => (RESERVED_NAMES.has(name) ? `${name}Item` : name);

/** Keys an object type or literal must quote: not identifiers, or special to objects (`__proto__`, `constructor`). */
const SPECIAL_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** A property name in a TypeScript type: quoted unless a plain identifier. */
const propKey = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) && !SPECIAL_KEYS.has(k) ? k : JSON.stringify(k));

/**
 * A property name in an object literal (the Zod shape): `__proto__` is computed (`["__proto__"]`),
 * since a plain or quoted `__proto__:` in a literal sets the prototype instead of adding a field.
 */
const literalKey = (k: string) => (k === "__proto__" ? `[${JSON.stringify(k)}]` : propKey(k));

interface Names {
  /** The name of every object shape to declare (shared by identical shapes under the same base name). */
  of: Map<ObjectShape, string>;
  /** One shape per declared name, in first-seen (pre-order) order. */
  order: { name: string; shape: ObjectShape }[];
  root: string;
}

/** Names every object shape after its key, deterministically: `Owner`, then `Owner2` for a different one. */
function nameObjects(shape: Shape, rootName: string): Names {
  const root = safeName(pascal(rootName));
  const of = new Map<ObjectShape, string>();
  const order: Names["order"] = [];
  const taken = new Map<string, string>();
  // A non-object root is a type alias that holds the root name.
  if (shape.kind !== "object") taken.set(root, "");
  const claim = (base: string, s: ObjectShape): { name: string; fresh: boolean } => {
    const sig = JSON.stringify(s);
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}${n}`;
      const owner = taken.get(name);
      if (owner === undefined) {
        taken.set(name, sig);
        return { name, fresh: true };
      }
      if (owner === sig) return { name, fresh: false };
    }
  };
  const visit = (s: Shape, hint: string) => {
    if (s.kind === "object") {
      const { name, fresh } = claim(safeName(pascal(hint)), s);
      of.set(s, name);
      if (!fresh) return;
      order.push({ name, shape: s });
      for (const f of s.fields) visit(f.shape, f.key);
    } else if (s.kind === "array") {
      if (s.items) visit(s.items, singular(hint));
    } else if (s.kind === "union") for (const o of s.options) visit(o, hint);
  };
  visit(shape, rootName);
  return { of, order, root };
}

/* TypeScript */

export function shapeToTypeScript(shape: Shape, rootName = "Root"): string {
  const names = nameObjects(shape, rootName);
  const expr = (s: Shape): string => {
    switch (s.kind) {
      case "unknown":
      case "null":
      case "boolean":
      case "number":
      case "string":
        return s.kind;
      case "array": {
        if (!s.items) return "unknown[]";
        const inner = expr(s.items);
        return s.items.kind === "union" ? `(${inner})[]` : `${inner}[]`;
      }
      case "object":
        return names.of.get(s)!;
      case "union": {
        const parts = s.options.filter((o) => o.kind !== "null").map(expr);
        if (s.options.some((o) => o.kind === "null")) parts.push("null");
        return parts.join(" | ");
      }
    }
  };
  const decls = names.order.map(({ name, shape: o }) => {
    const fields = o.fields.map((f) => `  ${propKey(f.key)}${f.optional ? "?" : ""}: ${expr(f.shape)};`);
    return fields.length ? `interface ${name} {\n${fields.join("\n")}\n}` : `interface ${name} {}`;
  });
  if (shape.kind !== "object") decls.unshift(`type ${names.root} = ${expr(shape)};`);
  return decls.join("\n\n");
}

/* Zod */

const ZOD_FORMATS: Record<StringFormat, string> = {
  "date-time": "z.iso.datetime({ offset: true })",
  date: "z.iso.date()",
  email: "z.email()",
  uri: "z.url()",
  uuid: "z.uuid()",
};

/** A Zod v4 module: nested object schemas first, then `rootSchema` and its inferred type. */
export function shapeToZod(shape: Shape, rootName = "Root"): string {
  const names = nameObjects(shape, rootName);
  const byName = new Map(names.order.map((o) => [o.name, o.shape]));
  const declared = new Set<string>();
  const decls: string[] = [];
  const rootConst = `${camel(names.root)}Schema`;
  const objectExpr = (o: ObjectShape): string => {
    if (!o.fields.length) return "z.object({})";
    const fields = o.fields.map((f) => `  ${literalKey(f.key)}: ${expr(f.shape)}${f.optional ? ".optional()" : ""},`);
    return `z.object({\n${fields.join("\n")}\n})`;
  };
  const declare = (name: string) => {
    if (declared.has(name)) return;
    declared.add(name);
    const body = objectExpr(byName.get(name)!);
    decls.push(`const ${camel(name)}Schema = ${body};`);
  };
  function expr(s: Shape): string {
    switch (s.kind) {
      case "unknown":
        return "z.unknown()";
      case "null":
        return "z.null()";
      case "boolean":
        return "z.boolean()";
      case "number":
        return s.integer ? "z.number().int()" : "z.number()";
      case "string":
        return s.format ? ZOD_FORMATS[s.format] : "z.string()";
      case "array":
        return `z.array(${s.items ? expr(s.items) : "z.unknown()"})`;
      case "object": {
        const name = names.of.get(s)!;
        declare(name);
        return `${camel(name)}Schema`;
      }
      case "union": {
        const parts = s.options.filter((o) => o.kind !== "null").map(expr);
        const nullable = s.options.some((o) => o.kind === "null");
        if (!parts.length) return "z.null()";
        const inner = parts.length === 1 ? parts[0]! : `z.union([${parts.join(", ")}])`;
        return nullable ? `${inner}.nullable()` : inner;
      }
    }
  }
  let root: string;
  if (shape.kind === "object") {
    declared.add(names.of.get(shape)!);
    root = objectExpr(shape);
  } else root = expr(shape);
  return [
    'import { z } from "zod";',
    ...decls,
    `export const ${rootConst} = ${root};`,
    `export type ${names.root} = z.infer<typeof ${rootConst}>;`,
  ].join("\n\n");
}

/* JSON Schema */

const PRIMITIVE: Partial<Record<Shape["kind"], true>> = { null: true, boolean: true, number: true, string: true };

/** A JSON Schema (draft 2020-12) of the shape. */
export function shapeToJsonSchema(shape: Shape): Record<string, unknown> {
  const typeName = (s: Shape) => (s.kind === "number" ? (s.integer ? "integer" : "number") : s.kind);
  const schema = (s: Shape): Record<string, unknown> => {
    switch (s.kind) {
      case "unknown":
        return {};
      case "null":
      case "boolean":
      case "number":
        return { type: typeName(s) };
      case "string":
        return s.format ? { type: "string", format: s.format } : { type: "string" };
      case "array":
        return { type: "array", items: s.items ? schema(s.items) : {} };
      case "object": {
        const required = s.fields.filter((f) => !f.optional).map((f) => f.key);
        // Own data properties: a "__proto__" key is a property of the schema, not its prototype.
        const properties: Record<string, unknown> = {};
        for (const f of s.fields) setOwn(properties, f.key, schema(f.shape));
        return { type: "object", properties, ...(required.length ? { required } : {}) };
      }
      case "union": {
        // A union holds one string member at most, so one format at most.
        if (s.options.every((o) => PRIMITIVE[o.kind])) {
          const str = s.options.find((o) => o.kind === "string");
          const format = str?.kind === "string" ? str.format : undefined;
          return { type: s.options.map(typeName), ...(format ? { format } : {}) };
        }
        return { anyOf: s.options.map(schema) };
      }
    }
  };
  return { $schema: "https://json-schema.org/draft/2020-12/schema", ...schema(shape) };
}
