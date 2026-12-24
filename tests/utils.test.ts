import { describe, expect, it } from "vitest";
import { prettyJson } from "../src/lib/mocks";
import { contrast, parseColor, toHex, toHsl } from "../src/lib/utils/color";
import { explainCron } from "../src/lib/utils/cron";
import { diffLines } from "../src/lib/utils/diff";
import { base64Decode, base64Encode, decodeWith, encodeWith, htmlUnescape } from "../src/lib/utils/encode";
import { hash, sri } from "../src/lib/utils/hash";
import { jsonPaths, parseJson, sortKeys, toTypeScript } from "../src/lib/utils/json";
import { jsonText } from "../src/lib/utils/json-exact";
import { decodeJwt, jwtChecks } from "../src/lib/utils/jwt";
import { runRegex } from "../src/lib/utils/regex";
import { parseTime } from "../src/lib/utils/time";
import { inspectUuid, uuidV7 } from "../src/lib/utils/uuid";

describe("encoding", () => {
  it("round-trips UTF-8 base64 and base64url", () => {
    expect(base64Encode("héllo ✓")).toBe("aMOpbGxvIOKckw==");
    expect(base64Decode("aMOpbGxvIOKckw")).toBe("héllo ✓");
    expect(base64Encode("??>", true)).toBe("Pz8-");
  });
  it("handles hex, entities and unicode escapes", () => {
    expect(encodeWith("hex", "AZ")).toBe("415a");
    expect(decodeWith("hex", "41 5a")).toBe("AZ");
    expect(htmlUnescape("&lt;a&gt; &#x27;&amp;&#39; &nbsp;")).toBe("<a> '&' \u00a0");
    expect(decodeWith("unicode", encodeWith("unicode", "é😀"))).toBe("é😀");
  });
  it("reads hex as people write it, and says when it is not hex", () => {
    for (const hex of ["0x48 0x65", "48:65", "\\x48\\x65", "0x48, 0x65", "4865"]) expect(decodeWith("hex", hex), hex).toBe("He");
    // Its letters a to f are not bytes to decode without a word.
    expect(() => decodeWith("hex", "hello")).toThrow(/not a hex digit/);
  });
  it("decodes every named entity and leaves what is no character", () => {
    expect(htmlUnescape("caf&eacute; &hellip; &frac12;")).toBe("café … ½");
    expect(htmlUnescape("&#99999999; &nosuchname;")).toBe("&#99999999; &nosuchname;");
  });
});

describe("JWT", () => {
  it("decodes header, payload and expiry", () => {
    const part = (o: object) => base64Encode(JSON.stringify(o), true);
    const token = `${part({ alg: "HS256" })}.${part({ sub: "1", exp: 1_000 })}.sig`;
    const d = decodeJwt(`Bearer ${token}`, 2_000_000);
    expect(d.header.alg).toBe("HS256");
    expect(d.expired).toBe(true);
    expect(d.claims[0]!.name).toBe("exp");
    expect(() => decodeJwt("nope")).toThrow(/three parts/);
  });

  it("rejects a header or payload that is JSON but not an object", () => {
    const enc = (s: string) => base64Encode(s, true);
    const payload = enc('{"exp":1}');
    for (const header of ["null", '"x"', "1", "[]"])
      expect(() => decodeJwt(`${enc(header)}.${payload}.sig`)).toThrow("The header is not base64url JSON");
    expect(() => decodeJwt("bnVsbA.eyJleHAiOjF9.sig")).toThrow("The header is not base64url JSON");
    expect(() => decodeJwt(`${enc('{"alg":"HS256"}')}.${enc("null")}.sig`)).toThrow("The payload is not base64url JSON");
  });

  it("skips time claims too large to be a date", () => {
    const part = (o: object) => base64Encode(JSON.stringify(o), true);
    const d = decodeJwt(`${part({ alg: "HS256" })}.${part({ exp: 1e13, iat: 1_000 })}.sig`, 2_000_000);
    expect(d.claims.map((c) => c.name)).toEqual(["iat"]);
    expect(d.expired).toBe(false);
    expect(jwtChecks(d, 2_000_000).find((c) => c.id === "exp")?.level).toBe("good");
  });
});

describe("hash", () => {
  it("computes SHA-256 and SRI", async () => {
    expect((await hash("SHA-256", "abc")).hex).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(await sri("abc")).toMatch(/^sha384-/);
  });
});

describe("UUID v7", () => {
  it("embeds the time and the version", () => {
    const id = uuidV7(Date.UTC(2026, 0, 2));
    expect(inspectUuid(id)).toMatchObject({ version: 7, variant: "RFC 9562", time: "2026-01-02T00:00:00.000Z" });
  });
});

describe("time", () => {
  it("reads seconds, milliseconds and ISO strings", () => {
    expect(parseTime("1700000000")!.iso).toBe("2023-11-14T22:13:20.000Z");
    expect(parseTime("1700000000000")!.unix).toBe(1700000000);
    expect(parseTime("2026-01-01T00:00:00Z")!.unix).toBe(1767225600);
    expect(parseTime("not a date")).toBeNull();
    // Typing one digit too many must not break the panel, which reads the text on every key.
    expect(parseTime("9".repeat(30))).toBeNull();
    expect(parseTime("99999999999999.9")).not.toBeNull();
  });
});

describe("regex & diff", () => {
  it("lists matches with groups", () => {
    const r = runRegex("(?<user>\\w+)@(\\w+)", "g", "a@b c@d");
    expect(r.matches.map((m) => m.named.user)).toEqual(["a", "c"]);
    expect(runRegex("(", "", "x").error).toBeTruthy();
  });
  it("diffs lines", () => {
    expect(diffLines("a\nb\nc", "a\nx\nc").map((l) => l.kind)).toEqual(["same", "del", "add", "same"]);
  });
  it("diffs large texts that differ in a few lines, with the right line numbers", () => {
    const lines = Array.from({ length: 8000 }, (_, i) => `line ${i + 1}`);
    const changed = lines.map((l, i) => (i === 3999 ? "changed" : l)).concat("added");
    const diff = diffLines([...lines, "end"].join("\n"), [...changed, "end"].join("\n"));
    expect(diff.filter((l) => l.kind !== "same")).toEqual([
      { kind: "del", text: "line 4000", a: 4000 },
      { kind: "add", text: "changed", b: 4000 },
      { kind: "add", text: "added", b: 8001 },
    ]);
    expect(diff.at(-1)).toEqual({ kind: "same", text: "end", a: 8001, b: 8002 });
  });
});

describe("cron", () => {
  it("explains and computes next runs", () => {
    const r = explainCron("30 9 * * 1-5", new Date(2026, 0, 2, 10, 0));
    expect(r.text).toBe("At 09:30, on Monday, Tuesday, Wednesday, Thursday and Friday");
    expect(r.next[0]!.getDay()).toBe(1);
    expect(r.next[0]!.getHours()).toBe(9);
    expect(explainCron("@hourly").text).toBe("At minute 0 of every hour");
    expect(() => explainCron("61 * * * *")).toThrow(/out of range/);
  });
  it("says every n minutes only when the hour is a multiple of n", () => {
    const text = (e: string) => explainCron(e).text;
    expect(text("*/15 * * * *")).toBe("Every 15 minutes");
    expect(text("*/1 * * * *")).toBe("Every minute");
    expect(text("*/45 * * * *")).toBe("At minute 0 and 45 of every hour");
    expect(text("*/30,5 * * * *")).toBe("At minute 0, 5 and 30 of every hour");
  });
  it("reads a week that ends on Sunday, and refuses what cron refuses", () => {
    expect(explainCron("0 9 * * FRI-SUN").text).toBe("At 09:00, on Sunday, Friday and Saturday");
    for (const [bad, message] of [
      ["0 22-2 * * *", /backwards in hour/],
      ["0 9 * * 5-1", /backwards in day of week/],
      ["5, * * * *", /out of range/],
      ["1/2/3 * * * *", /more than one step/],
      ["0x10 * * * *", /out of range/],
      ["1-2-3 * * * *", /not a range/],
    ] as const)
      expect(() => explainCron(bad), bad).toThrow(message);
  });
  it("combines the two day fields the way cron does", () => {
    const from = new Date(2026, 0, 1, 0, 0);
    const days = (e: string) => explainCron(e, from, 3).next.map((d) => d.getDate());
    // Both restricted: either is enough. 2026-01-05 is a Monday.
    expect(days("0 9 6 * 1")).toEqual([5, 6, 12]);
    // A field that starts with * is not a restriction: both must match (Mondays on an odd day).
    expect(days("0 9 */2 * 1")).toEqual([5, 19, 9]);
    expect(explainCron("0 9 6 * 1").text).toBe("At 09:00, on day 6 of the month or on Monday");
  });
});

describe("JSON tools", () => {
  it("locates syntax errors", () => {
    const r = parseJson('{\n "a": 1,\n}');
    expect(r.ok).toBe(false);
    expect(r.line).toBe(3);
  });
  it("keeps every digit of the numbers JavaScript cannot hold", () => {
    const text = '{"b":{"id":12345678901234567890},"a":[9007199254740993,1.50,1e400,100000000000000000000]}';
    const { value } = parseJson(text);
    expect(jsonText(value)).toBe('{"b":{"id":12345678901234567890},"a":[9007199254740993,1.5,1e400,100000000000000000000]}');
    expect(jsonText(sortKeys(value))).toMatch(/^{"a":\[9007199254740993/);
    expect(jsonPaths(value)).toContain("$.b.id = 12345678901234567890");
    expect(prettyJson(text)).toContain('"id": 12345678901234567890');
    // The value itself stays a plain one.
    expect((value as { b: { id: number } }).b.id).toBe(12345678901234567000);
  });
  it("keeps every digit of a document that is only a number", () => {
    const parsed = parseJson(" 12345678901234567890\n");
    expect(parsed.written).toBe("12345678901234567890");
    expect(jsonText(parsed.value, 2, parsed.written)).toBe("12345678901234567890");
    expect(prettyJson("12345678901234567890")).toBe("12345678901234567890");
    for (const text of ["42", "1.50", '"12345678901234567890"', "[12345678901234567890]"]) expect(parseJson(text).written).toBeUndefined();
  });
  it("derives TypeScript types and paths", () => {
    const ts = toTypeScript({ id: 1, tags: ["a"], owner: { name: "x" } });
    expect(ts).toContain("interface Root {");
    expect(ts).toContain("owner: Owner;");
    expect(jsonPaths({ a: [{ b: 1 }] })).toEqual(["$.a[0].b = 1"]);
  });
});

describe("colors", () => {
  it("converts and measures contrast", () => {
    const c = parseColor("rgb(14 116 144)")!;
    expect(toHex(c)).toBe("#0e7490");
    expect(toHsl(parseColor("#ff0000")!)).toBe("hsl(0 100% 50%)");
    expect(contrast(parseColor("#000")!, parseColor("#fff")!)).toBe(21);
    // Out of range is clamped as in CSS, never an invalid hex.
    expect(toHex(parseColor("rgb(300 0 0)")!)).toBe("#ff0000");
    expect(toHex(parseColor("rgb(0 0 0 / 150%)")!)).toBe("#000000");
    expect(toHex(parseColor("hsl(0 100% 150%)")!)).toBe("#ffffff");
    expect(parseColor("rgb(1.2.3 0 0)")).toBeNull();
  });
});
