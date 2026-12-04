import { describe, expect, it } from "vitest";
import { parseQuery, QUERY_GRAMMAR, runQuery, runQueryReport } from "../src/lib/viewer/query";

const store = {
  store: {
    book: [
      { category: "reference", author: "Nigel Rees", title: "Sayings", price: 8.95, tags: ["quotes"] },
      { category: "fiction", author: "Evelyn Waugh", title: "Sword", price: 12.99, tags: [] },
      { category: "fiction", author: "Herman Melville", title: "Moby Dick", isbn: "0-553", price: 8.99, tags: ["sea", "whale", "classic"] },
      { category: "fiction", author: "J. R. R. Tolkien", title: "LOTR", isbn: "0-395", price: 22.99, tags: ["fantasy"] },
    ],
    bicycle: { color: "red", price: 399 },
  },
  "a b": { "c.d": 1 },
};

const run = (src: string, value: unknown = store, limit?: number) => {
  const parsed = parseQuery(src);
  if (!parsed.ok) throw new Error(`${parsed.error} at ${parsed.at}`);
  return runQuery(parsed.query, value, limit);
};
const values = (src: string, value?: unknown, limit?: number) => run(src, value, limit).map((h) => h.value);
const paths = (src: string, value?: unknown, limit?: number) => run(src, value, limit).map((h) => h.path);
const error = (src: string) => {
  const parsed = parseQuery(src);
  return parsed.ok ? null : { error: parsed.error, at: parsed.at };
};

describe("JSONPath", () => {
  it("selects children by name, quoted name and index", () => {
    expect(values("$.store.bicycle.color")).toEqual(["red"]);
    expect(values("$['store']['bicycle']['color']")).toEqual(["red"]);
    expect(values('$["a b"]["c.d"]')).toEqual([1]);
    expect(values("$.store.book[0].title")).toEqual(["Sayings"]);
    expect(values("$.store.book[-1].title")).toEqual(["LOTR"]);
    expect(values("$.store.book[9]")).toEqual([]);
    expect(values("$")).toEqual([store]);
  });

  it("reports JSONPath-normalized paths, like the tree's copy path", () => {
    expect(paths("$.store.book[2].isbn")).toEqual(["$.store.book[2].isbn"]);
    expect(paths("$.store.book[-1]")).toEqual(["$.store.book[3]"]);
    expect(paths("$['a b']['c.d']")).toEqual(['$["a b"]["c.d"]']);
    expect(paths("$")).toEqual(["$"]);
  });

  it("supports wildcards and unions", () => {
    expect(values("$.store.bicycle.*")).toEqual(["red", 399]);
    expect(values("$.store.book[*].author")).toHaveLength(4);
    expect(values("$.store.book[0,2].title")).toEqual(["Sayings", "Moby Dick"]);
    expect(values("$.store.bicycle['price','color']")).toEqual([399, "red"]);
    expect(values("$.store.book[ 0 , -1 ].title")).toEqual(["Sayings", "LOTR"]);
  });

  it("slices arrays, with negative bounds and steps", () => {
    const n = [0, 1, 2, 3, 4, 5];
    expect(values("$[1:3]", n)).toEqual([1, 2]);
    expect(values("$[:2]", n)).toEqual([0, 1]);
    expect(values("$[4:]", n)).toEqual([4, 5]);
    expect(values("$[-2:]", n)).toEqual([4, 5]);
    expect(values("$[::2]", n)).toEqual([0, 2, 4]);
    expect(values("$[::-1]", n)).toEqual([5, 4, 3, 2, 1, 0]);
    expect(values("$[5:1:-2]", n)).toEqual([5, 3]);
    expect(values("$[::0]", n)).toEqual([]);
    expect(paths("$[1:3]", n)).toEqual(["$[1]", "$[2]"]);
  });

  it("walks descendants in document order", () => {
    expect(values("$..price")).toEqual([8.95, 12.99, 8.99, 22.99, 399]);
    expect(values("$..book[2].title")).toEqual(["Moby Dick"]);
    expect(values("$..[0]", { a: [1, [2, 3]], b: [4] })).toEqual([1, 2, 4]);
    // RFC 9535: [*] applied to the node, then to each descendant in document order.
    expect(paths("$..*", { a: { b: 1 }, c: [2] })).toEqual(["$.a", "$.c", "$.a.b", "$.c[0]"]);
  });

  it("filters with comparisons on every operator", () => {
    expect(values("$.store.book[?@.price < 9].title")).toEqual(["Sayings", "Moby Dick"]);
    expect(values("$.store.book[?@.price <= 8.99].title")).toEqual(["Sayings", "Moby Dick"]);
    expect(values("$.store.book[?@.price > 20].title")).toEqual(["LOTR"]);
    expect(values("$.store.book[?@.price >= 12.99].title")).toEqual(["Sword", "LOTR"]);
    expect(values("$.store.book[?@.category == 'reference'].title")).toEqual(["Sayings"]);
    expect(values('$.store.book[?(@.category != "fiction")].title')).toEqual(["Sayings"]);
    expect(values("$[?@ > 1]", [1, 2, 3])).toEqual([2, 3]);
    expect(values("$[?@.ok == true]", [{ ok: true }, { ok: false }, { ok: null }])).toEqual([{ ok: true }]);
    expect(values("$[?@.ok == null]", [{ ok: true }, { ok: null }, {}])).toEqual([{ ok: null }]);
  });

  it("combines filters with &&, ||, ! and parentheses", () => {
    expect(values("$.store.book[?@.category == 'fiction' && @.price < 10].title")).toEqual(["Moby Dick"]);
    expect(values("$.store.book[?@.price < 9 || @.price > 20].title")).toEqual(["Sayings", "Moby Dick", "LOTR"]);
    expect(values("$.store.book[?!(@.category == 'fiction')].title")).toEqual(["Sayings"]);
    expect(values("$.store.book[?(@.price < 9 || @.price > 20) && @.isbn].title")).toEqual(["Moby Dick", "LOTR"]);
  });

  it("tests existence and lengths", () => {
    expect(values("$.store.book[?@.isbn].title")).toEqual(["Moby Dick", "LOTR"]);
    expect(values("$.store.book[?!@.isbn].title")).toEqual(["Sayings", "Sword"]);
    expect(values("$.store.book[?length(@.tags) > 1].title")).toEqual(["Moby Dick"]);
    expect(values("$.store.book[?length(@.title) == 4].title")).toEqual(["LOTR"]);
    expect(values("$[?length(@) == 2]", [{ a: 1, b: 2 }, { a: 1 }])).toEqual([{ a: 1, b: 2 }]);
  });

  it("does not coerce types and reads the root with $", () => {
    expect(values("$[?@.n == '1']", [{ n: 1 }, { n: "1" }])).toEqual([{ n: "1" }]);
    expect(values("$[?@.n < 'b']", [{ n: 1 }, { n: "a" }])).toEqual([{ n: "a" }]);
    expect(
      values("$.items[?@.price > $.min].id", {
        min: 5,
        items: [
          { id: 1, price: 3 },
          { id: 2, price: 7 },
        ],
      }),
    ).toEqual([2]);
    expect(values("$[?@.x == @.y]", [{ x: [1, { a: 2 }], y: [1, { a: 2 }] }, { x: 1 }])).toHaveLength(1);
  });

  it("returns nothing for selectors on the wrong type, without throwing", () => {
    expect(values("$.a[0].b", { a: "text" })).toEqual([]);
    expect(values("$[0]", { 0: "x" })).toEqual([]);
    expect(values("$.length", [1, 2])).toEqual([]);
    expect(values("$[1:2]", "abc")).toEqual([]);
    expect(values("$[?@.a > 1]", 42)).toEqual([]);
  });
});

describe("jq-lite", () => {
  it("follows paths, indexes and iterates", () => {
    expect(values(".")).toEqual([store]);
    expect(values(".store.bicycle.color")).toEqual(["red"]);
    expect(values('.["a b"]["c.d"]')).toEqual([1]);
    expect(values('."a b"')).toEqual([{ "c.d": 1 }]);
    expect(values(".store.book[1].title")).toEqual(["Sword"]);
    expect(values(".store.book[-1].title")).toEqual(["LOTR"]);
    expect(values(".store.book[].price")).toEqual([8.95, 12.99, 8.99, 22.99]);
    expect(values(".store.bicycle[]")).toEqual(["red", 399]);
    expect(values(".[1:3]", [0, 1, 2, 3])).toEqual([[1, 2]]);
    expect(paths(".store.book[] | .title")).toEqual([0, 1, 2, 3].map((i) => `$.store.book[${i}].title`));
  });

  it("pipes into select with comparisons, and / or / not", () => {
    expect(values(".store.book[] | select(.price > 10) | .title")).toEqual(["Sword", "LOTR"]);
    expect(values('.store.book[] | select(.category == "fiction" and .price < 10) | .title')).toEqual(["Moby Dick"]);
    expect(values(".store.book[] | select(.price < 9 or .price > 20) | .title")).toEqual(["Sayings", "Moby Dick", "LOTR"]);
    expect(values(".store.book[] | select(.price < 9 || .price > 20) | .title")).toEqual(["Sayings", "Moby Dick", "LOTR"]);
    expect(values('.store.book[] | select(not (.category == "fiction")) | .title')).toEqual(["Sayings"]);
    expect(values(".store.book[] | select((.price < 9 or .price > 20) && .isbn) | .title")).toEqual(["Moby Dick", "LOTR"]);
    expect(values(".[] | select(.ok)", [{ ok: true }, { ok: false }, {}, { ok: 0 }])).toEqual([{ ok: true }, { ok: 0 }]);
    expect(values(".[] | select(.x == null)", [{ x: 1 }, {}])).toEqual([{}]);
    expect(values(".[] | select(. >= 2)", [1, 2, 3])).toEqual([2, 3]);
  });

  it("compares lengths, in a pipe or in parentheses", () => {
    expect(values(".store.book[] | select((.tags | length) > 1) | .title")).toEqual(["Moby Dick"]);
    expect(values(".store.book[] | select(.tags | length == 0) | .title")).toEqual(["Sword"]);
    expect(values('.store.book[] | select(.tags[] == "sea") | .title')).toEqual(["Moby Dick"]);
  });

  it("maps, lists keys and measures lengths, computed from the path of their input", () => {
    expect(run(".store.book | map(.price)")).toEqual([{ path: "$.store.book", value: [8.95, 12.99, 8.99, 22.99], computed: true }]);
    expect(values(".store.book | map(select(.isbn) | .isbn)")).toEqual([["0-553", "0-395"]]);
    expect(run(".store.bicycle | keys")).toEqual([{ path: "$.store.bicycle", value: ["color", "price"], computed: true }]);
    expect(values(".store.book | keys")).toEqual([[0, 1, 2, 3]]);
    expect(values(".store.book | length")).toEqual([4]);
    expect(values(".store.book[0].title | length")).toEqual([7]);
    expect(values(".store.bicycle | length")).toEqual([2]);
    expect(values(".a | length", { a: null })).toEqual([0]);
    expect(values(".[] | not", [true, null])).toEqual([false, true]);
    expect(values("..", { a: [1] })).toEqual([{ a: [1] }, [1], 1]);
  });

  it("marks computed results, and what is read inside them, as not located at their path", () => {
    const doc = { items: [{ name: "a" }, { name: "b" }, { name: "c" }] };
    expect(run(".items[1:3]", doc)).toEqual([{ path: "$.items", value: [{ name: "b" }, { name: "c" }], computed: true }]);
    expect(run(".items | map(.name)", doc)).toEqual([{ path: "$.items", value: ["a", "b", "c"], computed: true }]);
    expect(run(".items[1:3] | .[0].name", doc)).toEqual([{ path: "$.items", value: "b", computed: true }]);
    expect(run(".items[1:3][]", doc).every((h) => h.computed)).toBe(true);
    expect(run(".items | map(.name) | ..", doc).every((h) => h.computed)).toBe(true);
    for (const q of [".items | keys", ".items | length", ".items | not", '.items | "x"']) expect(run(q, doc)[0]!.computed, q).toBe(true);
    // Real locations carry no flag.
    expect(run(".items[1].name", doc)).toEqual([{ path: "$.items[1].name", value: "b" }]);
    expect(run("$.items[1:3]", doc).map((h) => h.path)).toEqual(["$.items[1]", "$.items[2]"]);
  });

  it("reads a missing member as null but yields nothing on the wrong type", () => {
    expect(run(".missing", { a: 1 })).toEqual([{ path: "$.missing", value: null }]);
    expect(values(".a.b", { a: "text" })).toEqual([]);
    expect(values(".[0]", { a: 1 })).toEqual([]);
    expect(values(".[5]", [1])).toEqual([]);
    expect(values(".a[]", { a: 3 })).toEqual([]);
    expect(values(".a | keys", { a: 3 })).toEqual([]);
    expect(values(".a | map(.x)", { a: 3 })).toEqual([]);
  });
});

describe("query errors and limits", () => {
  it("says where the query breaks", () => {
    expect(error("")).toEqual({ error: "Enter a query", at: 0 });
    expect(error("items")).toEqual({ error: "Query must start with $ (JSONPath) or . (jq)", at: 0 });
    expect(error("$.items[0")).toEqual({ error: 'Expected "]"', at: 9 });
    expect(error("$.items[0;")).toEqual({ error: 'Expected "," or "]", got ";"', at: 9 });
    expect(error("$.items['abc")).toEqual({ error: "Unterminated string", at: 8 });
    expect(error("$.items[?@.a = 1]")).toEqual({ error: "Use == to compare", at: 13 });
    expect(error("$.items[?match(@.a, 'x')]")).toEqual({ error: 'Function "match" is not supported (only length())', at: 9 });
    expect(error("$.items[?1]")).toEqual({ error: "Expected a comparison operator", at: 10 });
    expect(error("$.items #")).toEqual({ error: 'Unexpected character "#"', at: 8 });
    expect(error("$.")).toEqual({ error: "Expected a name", at: 2 });
    expect(error('.items[] | test("x")')).toEqual({
      error: 'Function "test" is not supported (only select, map, keys, length, not)',
      at: 11,
    });
    expect(error(".a | select(.b > 1")).toEqual({ error: 'Expected ")"', at: 18 });
    expect(error(".a |")).toEqual({ error: "Expected an expression", at: 4 });
    expect(error("$['\\q']")?.error).toBe('Invalid escape "\\q"');
    expect(error(`$[?${"(".repeat(200)}@.a${")".repeat(200)}]`)?.error).toBe("Query nested too deeply");
    expect(error(`.[] | select(${"(".repeat(200)}.a${")".repeat(200)})`)?.error).toBe("Query nested too deeply");
  });

  it("decodes string escapes", () => {
    expect(values("$['it\\'s']", { "it's": 1 })).toEqual([1]);
    expect(values('$["\\u0041"]', { A: 2 })).toEqual([2]);
  });

  it("stops at the limit, even on deep descendant walks", () => {
    const big = Array.from({ length: 50_000 }, (_, i) => ({ id: i, child: { id: -i } }));
    expect(run("$..id", big, 25)).toHaveLength(25);
    expect(paths("$[*].id", big, 3)).toEqual(["$[0].id", "$[1].id", "$[2].id"]);
    expect(run(".[] | .id", big, 10)).toHaveLength(10);
    expect(run("$..id", big)).toHaveLength(10_000);
    expect(run("$.x", big, 0)).toEqual([]);
  });

  it("says when the step budget ran out instead of passing partial results off as complete", () => {
    const zeros = new Array<number>(2300).fill(0);
    const grid = Array.from({ length: 2300 }, (_, i) => (i === 2299 ? [...zeros.slice(1), -1] : zeros));
    const parsed = parseQuery("$[?@[?@ == -1]]");
    if (!parsed.ok) throw new Error(parsed.error);
    expect(runQueryReport(parsed.query, grid).truncated).toBe(true);
    const flat = parseQuery("$[?$[?@ == -1]]");
    if (!flat.ok) throw new Error(flat.error);
    expect(runQueryReport(flat.query, new Array(3000).fill(0))).toEqual({ hits: [], truncated: true });
    expect(runQueryReport(flat.query, [0, -1])).toEqual({
      hits: [
        { path: "$[0]", value: 0 },
        { path: "$[1]", value: -1 },
      ],
      truncated: false,
    });
    // Stopping at the limit is not running out of budget.
    const all = parseQuery("$[*]");
    if (!all.ok) throw new Error(all.error);
    expect(runQueryReport(all.query, [1, 2, 3], 2)).toEqual({
      hits: [
        { path: "$[0]", value: 1 },
        { path: "$[1]", value: 2 },
      ],
      truncated: false,
    });
  });

  it("survives very deep documents", () => {
    let deep: unknown = 1;
    for (let i = 0; i < 5000; i++) deep = { a: deep };
    expect(run("$..a", deep, 3)).toHaveLength(3);
    expect(() => run("$..*", deep)).not.toThrow();
  });

  it("refuses huge queries with a message instead of overflowing the stack", () => {
    expect(error(`$${".a".repeat(20_000)}`)?.error).toMatch(/^Query too long/);
    expect(error(`.${" | .".repeat(20_000)}`)?.error).toMatch(/^Query too long/);
    expect(error(`$[?@.a${" && @.a".repeat(20_000)}]`)?.error).toMatch(/^Query too long/);
    expect(error(`$${".a".repeat(150)}`)?.error).toBe("Too many path segments (more than 100)");
    expect(error(`.a${".a".repeat(150)}`)?.error).toBe("Too many path steps (more than 100)");
    expect(error(`.${" | .".repeat(150)}`)?.error).toBe("Too many pipes (more than 100)");
    expect(error(`$[?@.a${" && @.a".repeat(150)}]`)?.error).toBe("Too many && operators (more than 100)");
    expect(error(`$[?@.a${" || @.a".repeat(150)}]`)?.error).toBe("Too many || operators (more than 100)");
    expect(error(`.[] | select(.a${" and .a".repeat(150)})`)?.error).toBe("Too many and operators (more than 100)");
    expect(error(`$[?${Array.from({ length: 30 }, () => `(@${"&&@".repeat(20)})`).join("||")}]`)?.error).toMatch(/^Query too complex/);
    // Within the limits, long chains still parse and run.
    expect(values(`$${".a".repeat(100)}`, {})).toEqual([]);
    expect(values(`.${" | .".repeat(100)}`, 7)).toEqual([7]);
  });

  it("compares very deep documents without overflowing the stack", () => {
    let a: unknown = 1;
    let b: unknown = 1;
    for (let i = 0; i < 3000; i++) {
      a = { a };
      b = { a: b };
    }
    const doc = { list: [a, 1], other: b };
    expect(values("$.list[?@ == $.other]", doc)).toHaveLength(1);
    expect(values("$.list[?@ != $.other]", doc)).toEqual([1]);
    expect(values(".list[] | select(. == 1)", doc)).toEqual([1]);
  });

  it("describes both syntaxes for a model", () => {
    expect(QUERY_GRAMMAR).toContain("JSONPath");
    expect(QUERY_GRAMMAR).toContain("select(");
    expect(QUERY_GRAMMAR).toMatch(/Not supported: regular expressions/);
  });
});
