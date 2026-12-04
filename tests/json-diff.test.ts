import { describe, expect, it } from "vitest";
import { diffJson, diffJsonLines, diffJsonReport } from "../src/lib/viewer/json-diff";
import { foldLines } from "../src/lib/viewer/tools";

describe("diffJson", () => {
  it("lists added, removed, changed and type changes with their paths", () => {
    const a = { name: "a", n: 1, gone: true, nested: { x: 1, "a b": 1 }, kind: "s", list: [1, 2, 3] };
    const b = { name: "b", n: 1, nested: { x: 2, "a b": 1, y: null }, kind: 5, list: [1, 2], extra: [] };
    expect(diffJson(a, b)).toEqual([
      { path: "$.name", kind: "changed", before: "a", after: "b" },
      { path: "$.gone", kind: "removed", before: true },
      { path: "$.nested.x", kind: "changed", before: 1, after: 2 },
      { path: "$.nested.y", kind: "added", after: null },
      { path: "$.kind", kind: "type", before: "s", after: 5 },
      { path: "$.list[2]", kind: "removed", before: 3 },
      { path: "$.extra", kind: "added", after: [] },
    ]);
  });

  it("reports nothing for equal values, and a type change for null vs object or array vs object", () => {
    expect(diffJson({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toEqual([]);
    expect(diffJson({ a: null }, { a: {} })).toEqual([{ path: "$.a", kind: "type", before: null, after: {} }]);
    expect(diffJson([], {})).toEqual([{ path: "$", kind: "type", before: [], after: {} }]);
  });

  it("matches array items by id when every item has a unique one (a heuristic)", () => {
    const a = [
      { id: 1, v: "a" },
      { id: 2, v: "b" },
      { id: 3, v: "c" },
    ];
    const b = [
      { id: 3, v: "c" },
      { id: 1, v: "A" },
      { id: 4, v: "d" },
    ];
    const report = diffJsonReport(a, b);
    expect(report.matchedById).toBe(true);
    expect(report.changes).toEqual([
      { path: "$[0].v", kind: "changed", before: "a", after: "A" },
      { path: "$[1]", kind: "removed", before: { id: 2, v: "b" } },
      { path: "$[2]", kind: "added", after: { id: 4, v: "d" } },
    ]);
    // By index instead.
    const byIndex = diffJsonReport(a, b, { matchById: false });
    expect(byIndex.matchedById).toBe(false);
    expect(byIndex.changes.map((c) => c.path)).toEqual(["$[0].id", "$[0].v", "$[1].id", "$[1].v", "$[2].id", "$[2].v"]);
  });

  it("falls back to index when ids are missing or repeated, and uses _id or key", () => {
    expect(diffJsonReport([{ id: 1 }, { x: 1 }], [{ id: 1 }, { x: 2 }]).matchedById).toBe(false);
    expect(diffJsonReport([{ id: 1 }, { id: 1 }], [{ id: 1 }, { id: 1 }]).matchedById).toBe(false);
    const r = diffJsonReport([{ _id: "a", n: 1 }], [{ _id: "a", n: 2 }]);
    expect(r.matchedById).toBe(true);
    expect(diffJsonReport([{ key: "k" }], [{ key: "k" }]).matchedById).toBe(true);
  });

  it("ignores key order past the depth cap, without overflowing the stack", () => {
    const nest = (inner: unknown, depth: number) => {
      let v = inner;
      for (let i = 0; i < depth; i++) v = { n: v };
      return v;
    };
    expect(diffJson(nest({ a: 1, b: [{ c: 1, d: 2 }] }, 250), nest({ b: [{ d: 2, c: 1 }], a: 1 }, 250))).toEqual([]);
    expect(diffJson(nest([{ a: 1, b: 2 }], 250), nest([{ b: 2, a: 1 }], 250))).toEqual([]);
    expect(diffJson(nest({ a: 1, b: 2 }, 250), nest({ b: 2, a: 3 }, 250))).toHaveLength(1);
    expect(diffJson(nest({ a: 1 }, 250), nest({ a: 1, b: 2 }, 250))).toHaveLength(1);
    expect(diffJson(nest({ a: 0 }, 250), nest({ a: -0 }, 250))).toEqual([]);
    expect(diffJson(nest(nest(1, 50_000), 250), nest(nest(1, 50_000), 250))).toEqual([]);
  });

  it("stops at the cap", () => {
    const a = Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`k${i}`, i]));
    const report = diffJsonReport(a, {}, { max: 10 });
    expect(report.changes).toHaveLength(10);
    expect(report.truncated).toBe(true);
    expect(diffJson(a, {}, { max: 10 })).toHaveLength(10);
  });
});

describe("diffJsonLines", () => {
  it("diffs pretty-printed JSON with sorted keys", () => {
    const lines = diffJsonLines({ b: 1, a: 2 }, { a: 2, b: 3 });
    expect(lines.map((l) => `${l.kind}:${l.text}`)).toEqual(["same:{", 'same:  "a": 2,', 'del:  "b": 1', 'add:  "b": 3', "same:}"]);
  });

  it("folds long unchanged runs", () => {
    const a = Array.from({ length: 30 }, (_, i) => i);
    const b = [...a];
    b[15] = 99;
    const folded = foldLines(diffJsonLines(a, b), 3);
    const kinds = folded.map((l) => l.kind);
    expect(kinds.filter((k) => k === "fold")).toHaveLength(2);
    expect(folded.filter((l) => l.kind === "del" || l.kind === "add")).toHaveLength(2);
    expect(folded.length).toBeLessThan(16);
  });
});
