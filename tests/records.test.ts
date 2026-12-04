import { describe, expect, it } from "vitest";
import { MAX_CELL_CHARS, MAX_RECORD_COLUMNS, recordsOf } from "../src/lib/viewer/records";

describe("recordsOf", () => {
  it("turns an array of objects into columns and rows", () => {
    const r = recordsOf([
      { id: 1, name: "Ada", tags: ["x"] },
      { id: 2, city: "Paris", owner: { n: 1 }, ok: true, none: null },
    ])!;
    expect(r.columns).toEqual(["id", "name", "tags", "city", "owner", "ok", "none"]);
    expect(r.rows).toEqual([
      ["1", "Ada", '["x"]', "", "", "", ""],
      ["2", "", "", "Paris", '{"n":1}', "true", "null"],
    ]);
    expect(r.values).toHaveLength(2);
  });

  it("needs at least 80 % plain objects, and puts the others in a (value) column", () => {
    expect(recordsOf([{ a: 1 }, 2])).toBeNull();
    expect(recordsOf([{ a: 1 }, [1], { a: 2 }])).toBeNull();
    const r = recordsOf([{ a: 1 }, { a: 2 }, { a: 3 }, { a: 4 }, "x"])!;
    expect(r.columns).toEqual(["a", "(value)"]);
    expect(r.rows[4]).toEqual(["", "x"]);
    expect(r.rows[0]).toEqual(["1", ""]);
  });

  it("names the value column so it never clashes with a key", () => {
    const r = recordsOf([{ "(value)": 1 }, { "(value)": 2, "(value) 2": 3 }, { "(value)": 4 }, { "(value)": 5 }, "x"])!;
    expect(r.columns).toEqual(["(value)", "(value) 2", "(value) 3"]);
    expect(new Set(r.columns).size).toBe(r.columns.length);
    expect(r.rows[0]).toEqual(["1", "", ""]);
    expect(r.rows[4]).toEqual(["", "", "x"]);
  });

  it("rejects what is not a non-empty array", () => {
    expect(recordsOf([])).toBeNull();
    expect(recordsOf({ items: [{ a: 1 }] })).toBeNull();
    expect(recordsOf("a")).toBeNull();
    expect(recordsOf(null)).toBeNull();
    expect(recordsOf([1, 2, 3])).toBeNull();
  });

  it("reads own keys only and caps columns and long cells", () => {
    const r = recordsOf([{ a: 1 }, { constructor: "c" }])!;
    expect(r.rows[0]).toEqual(["1", ""]);
    expect(r.rows[1]).toEqual(["", "c"]);
    const wide = Object.fromEntries(Array.from({ length: MAX_RECORD_COLUMNS + 50 }, (_, i) => [`k${i}`, i]));
    expect(recordsOf([wide])!.columns).toHaveLength(MAX_RECORD_COLUMNS);
    const long = recordsOf([{ a: { s: "x".repeat(MAX_CELL_CHARS * 2) } }])!;
    expect(long.rows[0]![0]!.length).toBe(MAX_CELL_CHARS + 1);
    expect(long.rows[0]![0]!.endsWith("…")).toBe(true);
  });
});
