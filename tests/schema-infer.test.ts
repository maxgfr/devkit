import { describe, expect, it } from "vitest";
import { z } from "zod";
import { inferShape, mergeShapes, shapeToJsonSchema, shapeToTypeScript, shapeToZod, stringFormat } from "../src/lib/utils/schema";

describe("inferShape", () => {
  it("reads primitives, integers and empty arrays", () => {
    expect(inferShape(null)).toEqual({ kind: "null" });
    expect(inferShape(true)).toEqual({ kind: "boolean" });
    expect(inferShape(3)).toEqual({ kind: "number", integer: true });
    expect(inferShape(3.5)).toEqual({ kind: "number", integer: false });
    expect(inferShape("hi")).toEqual({ kind: "string" });
    expect(inferShape([])).toEqual({ kind: "array", items: null });
    expect(inferShape(undefined)).toEqual({ kind: "unknown" });
  });

  it("merges array items: missing fields become optional, in first-seen order", () => {
    expect(
      inferShape([
        { a: 1, b: "x" },
        { a: 2.5, c: true },
      ]),
    ).toEqual({
      kind: "array",
      items: {
        kind: "object",
        fields: [
          { key: "a", shape: { kind: "number", integer: false }, optional: false },
          { key: "b", shape: { kind: "string" }, optional: true },
          { key: "c", shape: { kind: "boolean" }, optional: true },
        ],
      },
    });
  });

  it("makes unions of mixed types and nullable types from null", () => {
    expect(inferShape([1, "a", 2])).toEqual({
      kind: "array",
      items: {
        kind: "union",
        options: [{ kind: "number", integer: true }, { kind: "string" }],
      },
    });
    expect(inferShape([{ v: "a" }, { v: null }])).toMatchObject({
      items: { fields: [{ key: "v", shape: { kind: "union", options: [{ kind: "string" }, { kind: "null" }] }, optional: false }] },
    });
  });

  it("merges two objects into one, and nested arrays item by item", () => {
    const s = inferShape([{ tags: [] }, { tags: ["a"] }, { tags: [1] }]);
    expect(s).toEqual({
      kind: "array",
      items: {
        kind: "object",
        fields: [
          {
            key: "tags",
            shape: { kind: "array", items: { kind: "union", options: [{ kind: "string" }, { kind: "number", integer: true }] } },
            optional: false,
          },
        ],
      },
    });
  });

  it("unknown absorbs anything it merges with", () => {
    expect(mergeShapes({ kind: "unknown" }, { kind: "string" })).toEqual({ kind: "unknown" });
  });

  it("samples only maxItems items and stops at maxDepth", () => {
    expect(inferShape([1, 2, "three"], { maxItems: 2 })).toEqual({ kind: "array", items: { kind: "number", integer: true } });
    expect(inferShape({ a: { b: { c: 1 } } }, { maxDepth: 1 })).toEqual({
      kind: "object",
      fields: [
        { key: "a", shape: { kind: "object", fields: [{ key: "b", shape: { kind: "unknown" }, optional: false }] }, optional: false },
      ],
    });
  });
});

describe("string formats", () => {
  it("recognizes date-time, date, email, uri and uuid", () => {
    expect(stringFormat("2024-01-02T03:04:05Z")).toBe("date-time");
    expect(stringFormat("2024-01-02T03:04:05.123+02:00")).toBe("date-time");
    expect(stringFormat("2024-02-29")).toBe("date");
    expect(stringFormat("ada@example.com")).toBe("email");
    expect(stringFormat("https://example.com/a?b=1")).toBe("uri");
    expect(stringFormat("0f8fad5b-d9cb-469f-a165-70867728950e")).toBe("uuid");
  });

  it("leaves look-alikes and huge strings alone", () => {
    for (const s of [
      "2023-02-30",
      "2024-01-02T03:04",
      "2024-01-02 03:04:05Z",
      "ada@example",
      "a@@b.com",
      "a b@c.com",
      "ab'@example.com",
      "ftp://example.com",
      "https://",
      "0f8fad5b-d9cb-069f-a165-70867728950e",
      "hello",
      `https://example.com/${"a".repeat(5000)}`,
    ])
      expect(stringFormat(s), s).toBeUndefined();
  });

  it("keeps a format only when every sampled string has it", () => {
    expect(inferShape(["2024-01-02", "2024-03-04"])).toEqual({ kind: "array", items: { kind: "string", format: "date" } });
    expect(inferShape(["2024-01-02", "soon"])).toEqual({ kind: "array", items: { kind: "string" } });
    expect(inferShape(["2024-01-02", "a@b.io"])).toEqual({ kind: "array", items: { kind: "string" } });
  });

  it("stays fast on a 1 MB string", () => {
    const start = performance.now();
    expect(inferShape(`${"a".repeat(1_000_000)}@`)).toEqual({ kind: "string" });
    expect(performance.now() - start).toBeLessThan(200);
  });
});

const SAMPLE = {
  id: 7,
  owner: { name: "Ada", email: "ada@example.com" },
  items: [
    { sku: "a-1", price: 9.5, added: "2024-01-02T03:04:05Z" },
    { sku: "b-2", price: 3, note: null },
  ],
  "x-tags": ["new", 1],
  extra: [],
};

describe("shapeToTypeScript", () => {
  it("names nested interfaces after their keys, items singularized", () => {
    expect(shapeToTypeScript(inferShape(SAMPLE))).toBe(`interface Root {
  id: number;
  owner: Owner;
  items: Item[];
  "x-tags": (string | number)[];
  extra: unknown[];
}

interface Owner {
  name: string;
  email: string;
}

interface Item {
  sku: string;
  price: number;
  added?: string;
  note?: null;
}`);
  });

  it("aliases a non-object root and marks nullable fields", () => {
    expect(shapeToTypeScript(inferShape([{ a: "x" }, { a: null }]), "Rows")).toBe(`type Rows = Row[];

interface Row {
  a: string | null;
}`);
    expect(shapeToTypeScript(inferShape([{ id: 1 }, "x", null]))).toBe(`type Root = (RootItem | string | null)[];

interface RootItem {
  id: number;
}`);
  });

  it("dedupes name clashes deterministically and reuses identical shapes", () => {
    const ts = shapeToTypeScript(inferShape({ a: { owner: { id: 1 } }, b: { owner: { name: "x" } }, c: { owner: { id: 2 } } }));
    expect(ts).toContain("interface Owner {\n  id: number;\n}");
    expect(ts).toContain("interface Owner2 {\n  name: string;\n}");
    expect(ts).toContain("interface C {\n  owner: Owner;\n}");
    expect(ts.match(/interface Owner\b/g)).toHaveLength(1);
  });
});

describe("shapeToZod", () => {
  it("declares nested schemas first, with v4 format helpers", () => {
    expect(shapeToZod(inferShape(SAMPLE))).toBe(`import { z } from "zod";

const ownerSchema = z.object({
  name: z.string(),
  email: z.email(),
});

const itemSchema = z.object({
  sku: z.string(),
  price: z.number(),
  added: z.iso.datetime({ offset: true }).optional(),
  note: z.null().optional(),
});

export const rootSchema = z.object({
  id: z.number().int(),
  owner: ownerSchema,
  items: z.array(itemSchema),
  "x-tags": z.array(z.union([z.string(), z.number().int()])),
  extra: z.array(z.unknown()),
});

export type Root = z.infer<typeof rootSchema>;`);
  });

  it("validates the sample it was inferred from", () => {
    const value = {
      ...SAMPLE,
      owner: { ...SAMPLE.owner, site: "https://example.com/", born: "1815-12-10", key: "0f8fad5b-d9cb-469f-a165-70867728950e" },
      maybe: [{ v: 1 }, null],
    };
    const code = shapeToZod(inferShape(value))
      .replace(/^import .*$/m, "")
      .replace(/^export type .*$/m, "")
      .replace(/export /g, "");
    const schema = new Function("z", `${code}\nreturn rootSchema;`)(z) as z.ZodType;
    expect(schema.safeParse(value).success).toBe(true);
    expect(schema.safeParse({ ...value, owner: { ...value.owner, email: "nope" } }).success).toBe(false);
  });

  it("validates samples with unsafe integers and emails Zod would reject", () => {
    for (const value of [{ big: 1.2e19, n: 3 }, { mail: "ab'@example.com" }, { mail: "a'.b@example.com" }]) {
      const code = shapeToZod(inferShape(value))
        .replace(/^import .*$/m, "")
        .replace(/^export type .*$/m, "")
        .replace(/export /g, "");
      const schema = new Function("z", `${code}\nreturn rootSchema;`)(z) as z.ZodType;
      expect(schema.safeParse(value).success).toBe(true);
    }
    expect(inferShape(1.2e19)).toEqual({ kind: "number", integer: false });
    expect(inferShape(2 ** 53 - 1)).toEqual({ kind: "number", integer: true });
  });
});

describe("shapeToJsonSchema", () => {
  it("writes draft 2020-12 with required fields, formats and nullable types", () => {
    expect(
      shapeToJsonSchema(
        inferShape([
          { id: 1, at: "2024-01-02", v: "a" },
          { id: 2, v: null, o: [{ k: 1 }, null] },
        ]),
      ),
    ).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          at: { type: "string", format: "date" },
          v: { type: ["string", "null"] },
          o: {
            type: "array",
            items: { anyOf: [{ type: "object", properties: { k: { type: "integer" } }, required: ["k"] }, { type: "null" }] },
          },
        },
        required: ["id", "v"],
      },
    });
    expect(shapeToJsonSchema(inferShape([]))).toEqual({
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "array",
      items: {},
    });
  });
});

describe("names and keys that would break the code", () => {
  const value = JSON.parse(
    '{"date": {"y": 1}, "string": {"s": "a"}, "record": [{"r": 1}], "response": {"ok": true}, "__proto__": {"p": 1}, "constructor": "c", "a-b": 1, "prototype": 2}',
  );

  it("keeps a __proto__ key as a field when inferring", () => {
    const shape = inferShape(value);
    expect(shape.kind === "object" && shape.fields.map((f) => f.key)).toEqual([
      "date",
      "string",
      "record",
      "response",
      "__proto__",
      "constructor",
      "a-b",
      "prototype",
    ]);
  });

  it("suffixes type names that are globals, built-in types or keywords, deterministically", () => {
    const ts = shapeToTypeScript(inferShape(value));
    for (const name of ["DateItem", "StringItem", "RecordItem", "ResponseItem"]) expect(ts).toContain(`interface ${name} {`);
    for (const name of ["Date", "String", "Record", "Response"]) expect(ts).not.toContain(`interface ${name} {`);
    expect(ts).toBe(shapeToTypeScript(inferShape(value)));
    expect(shapeToTypeScript(inferShape(1), "Partial")).toBe("type PartialItem = number;");
    expect(shapeToTypeScript(inferShape({ a: 1 }), "Error")).toContain("interface ErrorItem {");
    // A real key named like the suffixed one still gets its own name.
    expect(shapeToTypeScript(inferShape({ date: { a: 1 }, dateItem: { b: 1 } }))).toContain("interface DateItem2 {");
  });

  it("quotes special and non-identifier keys in TypeScript", () => {
    const ts = shapeToTypeScript(inferShape(value));
    expect(ts).toContain('  "__proto__": Proto;');
    expect(ts).toContain('  "constructor": string;');
    expect(ts).toContain('  "a-b": number;');
    expect(ts).toContain('  "prototype": number;');
  });

  it("makes __proto__ a real field of the Zod object", () => {
    const code = shapeToZod(inferShape(value));
    expect(code).toContain('  ["__proto__"]: protoSchema,');
    expect(code).toContain("const dateItemSchema = z.object(");
    const body = code
      .replace(/^import .*$/m, "")
      .replace(/^export type .*$/m, "")
      .replace(/export /g, "");
    const schema = new Function("z", `${body}\nreturn rootSchema;`)(z) as z.ZodObject;
    expect(schema.safeParse(value).success).toBe(true);
    // A field of the shape, not the prototype of the shape object (Zod itself does not validate __proto__ values).
    expect(Object.keys(schema.shape)).toContain("__proto__");
    expect(Object.keys(schema.shape)).toContain("constructor");
  });

  it("writes __proto__ as a JSON Schema property", () => {
    const schema = shapeToJsonSchema(inferShape(value)) as { properties: Record<string, unknown>; required: string[] };
    expect(Object.getPrototypeOf(schema.properties)).toBe(Object.prototype);
    expect(Object.keys(schema.properties)).toContain("__proto__");
    expect(JSON.stringify(schema)).toContain('"__proto__":{"type":"object"');
    expect(schema.required).toContain("__proto__");
  });
});
