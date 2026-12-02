import { describe, expect, it } from "vitest";
import { type DataDoc, renderDataContext } from "../src/lib/ai/data";
import { isSensitiveKey, redactCsvLines, redactJson, redactKeyedText } from "../src/lib/ai/redact";
import { redactGraphqlQuery, renderRequestContext } from "../src/lib/ai/request";
import { sampleValue } from "../src/lib/data-ai";
import { maskPii } from "../src/lib/datalayer";

describe("isSensitiveKey", () => {
  it("recognizes credential-named keys in any case style", () => {
    for (const k of ["password", "Password", "userPassword", "passwd", "sessionId", "session_id", "otp", "OTP", "api_key", "apiKey"])
      expect(isSensitiveKey(k), k).toBe(true);
    for (const k of ["x-api-key", "accessToken", "refresh_token", "client.secret", "cvv", "pin"]) expect(isSensitiveKey(k), k).toBe(true);
    for (const k of ["name", "id", "email", "passenger", "keyboard", "tokenizer", "author", "spinner"])
      expect(isSensitiveKey(k), k).toBe(false);
  });
});

describe("redactJson", () => {
  it("masks credential-named strings and numbers, in arrays too", () => {
    const out = redactJson({
      password: "hunter2hunter2",
      pin: 12345678,
      otp: [123456, "654321"],
      sessionId: "abc",
      ok: true,
      name: "Ada",
    }) as Record<string, unknown>;
    expect(out.password).not.toBe("hunter2hunter2");
    expect(String(out.pin)).not.toContain("12345678");
    expect(typeof out.pin).toBe("string");
    expect(JSON.stringify(out.otp)).not.toMatch(/123456|654321/);
    expect(out.sessionId).not.toBe("abc");
    expect(out.ok).toBe(true);
    expect(out.name).toBe("Ada");
  });

  it("masks personal data in values and keys with `pii`", () => {
    const out = redactJson({ "ada.lovelace@example.com": { role: "admin" }, contact: "write to ada.lovelace@example.com" }, { pii: true });
    const text = JSON.stringify(out);
    expect(text).not.toContain("ada.lovelace@example.com");
    expect(text).toContain("admin");
    // Without `pii`, only credentials.
    expect(JSON.stringify(redactJson({ contact: "ada.lovelace@example.com" }))).toContain("ada.lovelace@example.com");
  });

  it("keeps two keys masked to the same text, and a __proto__ key as a field", () => {
    const out = redactJson({ "a@example.com": 1, "b@example.com": 2 }, { pii: true }) as Record<string, unknown>;
    expect(Object.values(out)).toEqual([1, 2]);
    const proto = redactJson(JSON.parse('{"__proto__": {"password": "hunter2hunter2"}, "a": 1}')) as Record<string, unknown>;
    expect(Object.getPrototypeOf(proto)).toBe(Object.prototype);
    expect(Object.keys(proto)).toEqual(["__proto__", "a"]);
    expect(JSON.stringify(proto)).not.toContain("hunter2hunter2");
  });
});

describe("redactKeyedText and redactCsvLines", () => {
  it("masks the literals of credential-named keys in text that may not parse", () => {
    const out = redactKeyedText('{"user": "ada", "password": "hunter2hunter2", "pin": 12345678, "items": [');
    expect(out).toContain('"user": "ada"');
    expect(out).not.toContain("hunter2hunter2");
    expect(out).not.toContain("12345678");
  });

  it("masks the cells of credential-named columns", () => {
    const lines = redactCsvLines(["id,email,password,note", '1,a@x.co,"hunter, 2",ok', "2,b@x.co,s3cretpass,fine"], ",");
    expect(lines[0]).toBe("id,email,password,note");
    expect(lines.join("\n")).not.toMatch(/hunter|s3cretpass/);
    expect(lines[1]!.endsWith(",ok")).toBe(true);
    expect(lines[2]!.split(",")).toHaveLength(4);
    expect(redactCsvLines(["a\tb", "1\t2"], "\t")).toEqual(["a\tb", "1\t2"]);
    expect(redactCsvLines(["user\tsessionId", "ada\tabcdef123456"], "\t")[1]).not.toContain("abcdef123456");
  });
});

describe("data page Ask AI: credentials", () => {
  const jsonDoc = (value: unknown): DataDoc => ({
    url: "https://api.example.com/users.json",
    format: "json",
    contentType: "application/json",
    text: JSON.stringify(value),
    value,
  });

  it("masks password, sessionId and otp values, numeric ones included", () => {
    const ctx = renderDataContext(
      jsonDoc({ users: [{ name: "Ada", password: "hunter2hunter2", sessionId: "sess-9f8e7d6c5b4a", otp: 482913, pin: 12345678 }] }),
      60_000,
    );
    for (const secret of ["hunter2hunter2", "sess-9f8e7d6c5b4a", "482913", "12345678"]) expect(ctx.text).not.toContain(secret);
    expect(ctx.text).toContain('"name": "Ada"');
    expect(ctx.masked).toBe(true);
  });

  it("masks e-mail keys", () => {
    const ctx = renderDataContext(jsonDoc({ byEmail: { "ada.lovelace@example.com": { visits: 3 } } }), 60_000);
    expect(ctx.text).not.toContain("ada.lovelace@example.com");
    expect(ctx.text).toContain('"visits": 3');
  });

  it("masks CSV columns named like credentials, and JSON Lines values", () => {
    const csv = renderDataContext(
      { url: "https://x.test/u.csv", format: "csv", contentType: "text/csv", text: "user,password\nada,hunter2hunter2\n" },
      60_000,
    );
    expect(csv.text).not.toContain("hunter2hunter2");
    expect(csv.text).toContain("user,password");
    expect(csv.masked).toBe(true);
    const jsonl = renderDataContext(
      {
        url: "https://x.test/u.jsonl",
        format: "jsonl",
        contentType: "application/x-ndjson",
        text: '{"user": "ada", "token": 1234567890}\n{"user": "bob"}\n',
        value: [{ user: "ada", token: 1234567890 }, { user: "bob" }],
      },
      60_000,
    );
    expect(jsonl.text).not.toContain("1234567890");
    expect(jsonl.text).toContain('{"user": "bob"}');
  });

  it("masks credentials in text that does not parse", () => {
    const ctx = renderDataContext(
      { url: "https://x.test/a.json", format: "json", contentType: "application/json", text: '{"password": "hunter2hunter2", ' },
      60_000,
    );
    expect(ctx.text).not.toContain("hunter2hunter2");
  });
});

describe("GraphQL query text", () => {
  it("masks inline credential arguments and e-mail addresses", () => {
    const q = 'mutation { login(email: "ada.lovelace@example.com", password: "hunter2", pin: 12345678, remember: true) { token } }';
    const out = redactGraphqlQuery(q);
    expect(out).not.toContain("hunter2");
    expect(out).not.toContain("12345678");
    expect(out).not.toContain("ada.lovelace@example.com");
    expect(out).toContain("remember: true");
    expect(out).toContain("{ token }");
    expect(redactGraphqlQuery('{ a(secret: """multi\nline""") }')).not.toContain("multi\nline");
  });

  it("sends the redacted query in the request context", () => {
    const query = 'mutation { login(email: "ada.lovelace@example.com", password: "hunter2") { ok } }';
    const ctx = renderRequestContext(
      { method: "POST", url: "https://api.test/graphql", status: 200, requestHeaders: [], responseHeaders: [] },
      {
        request: { batched: false, operations: [], transport: "post-json" } as never,
        operation: { index: 0, type: "mutation", name: null, query } as never,
      },
      20_000,
    );
    expect(ctx).not.toContain("hunter2");
    expect(ctx).not.toContain("ada.lovelace@example.com");
    expect(ctx).toContain("login(");
  });
});

describe("prototype keys", () => {
  it("keeps __proto__ as data in samples and masked copies", () => {
    const value = JSON.parse('{"__proto__": {"x": 1}, "a": 2}');
    const sample = sampleValue(value, { maxItems: 5, maxString: 10, maxDepth: 5 }) as Record<string, unknown>;
    expect(Object.getPrototypeOf(sample)).toBe(Object.prototype);
    expect(JSON.stringify(sample)).toBe('{"__proto__":{"x":1},"a":2}');
    expect(JSON.stringify(maskPii(value))).toBe('{"__proto__":{"x":1},"a":2}');
  });
});
