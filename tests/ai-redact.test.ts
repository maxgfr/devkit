import { describe, expect, it } from "vitest";
import { type DataDoc, renderDataContext } from "../src/lib/ai/data";
import { isSensitiveKey, redactCsvRecords, redactJson, redactKeyedText, redactText } from "../src/lib/ai/redact";
import { type Delimiter, rawCsvRecords } from "../src/lib/formats/csv";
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

  it("recognizes the numbered fields of sign-up and change-password forms", () => {
    for (const k of ["password1", "password2", "newPassword2", "new_password1", "pwd2", "token2"]) expect(isSensitiveKey(k), k).toBe(true);
    for (const k of ["auth0_domain", "address2", "password1_length"]) expect(isSensitiveKey(k), k).toBe(false);
    expect(redactKeyedText("username=ada&password1=hunter2pw&password2=hunter2pw")).not.toContain("hunter2pw");
    expect(redactText("https://x.test/join?user=ada&password1=hunter2pw")).toBe("https://x.test/join?user=ada&password1=[redacted]");
  });
});

describe("form and URL names", () => {
  it("masks bracketed names, percent-encoded or not", () => {
    for (const [open, close] of [
      ["[", "]"],
      ["%5B", "%5D"],
    ]) {
      const body = `user${open}email${close}=ada&user${open}password${close}=hunter2pw&page${open}size${close}=20`;
      expect(redactKeyedText(body)).not.toContain("hunter2pw");
      expect(redactKeyedText(body)).toContain(`page${open}size${close}=20`);
      expect(redactText(`https://x.test/join?${body}`)).toBe(`https://x.test/join?${body.replace("hunter2pw", "[redacted]")}`);
    }
  });
});

describe("percent-encoded values", () => {
  const variables = JSON.stringify({ input: { email: "ada", password: "hunter2pw" }, first: 10 });

  it("masks the credentials of JSON held in a URL or a form field", () => {
    // Chrome leaves the braces as they are in a query typed by hand, a client encodes them.
    for (const encoded of [encodeURIComponent(variables), variables.replaceAll('"', "%22")]) {
      const out = redactText(`GET https://x.test/graphql?operationName=Join&variables=${encoded}&v=2 HTTP/2`);
      expect(out).not.toContain("hunter2pw");
      expect(out).toMatch(/^GET https:\/\/x\.test\/graphql\?operationName=Join&variables=\S+&v=2 HTTP\/2$/);
      expect(decodeURIComponent(out)).toContain('"email":"ada"');
      expect(redactKeyedText(`data=${encoded}&page=2`)).not.toContain("hunter2pw");
    }
  });

  it("masks the credentials of a URL held in another", () => {
    const next = encodeURIComponent("https://app.test/cb?access_token=hunter2pw&tab=a");
    expect(redactText(`https://x.test/go?next=${next}`)).not.toContain("hunter2pw");
  });

  it("leaves values without credentials as they are written", () => {
    for (const url of [
      `https://x.test/a?filter=${encodeURIComponent('{"id":12345678901234567890}')}`,
      "https://x.test/a?data=%7B%22a%22%3A%zz",
      "https://x.test/a?hash=YWJjZA%3D%3D&q=a+b%22",
    ])
      expect(redactText(url)).toBe(url);
  });
});

describe("multipart bodies", () => {
  const body = (value: string) =>
    [
      "------x",
      'Content-Disposition: form-data; name="email"',
      "",
      "ada",
      "------x",
      'Content-Disposition: form-data; name="user[password]"',
      "",
      value,
      "------x--",
      "",
    ].join("\r\n");

  it("masks the field named like a credential, and no other", () => {
    const out = redactKeyedText(body("hunter2pw"));
    expect(out).not.toContain("hunter2pw");
    expect(out).toContain('name="email"\r\n\r\nada\r\n------x\r\n');
    expect(out).toContain('name="user[password]"\r\n\r\n');
    expect(out.endsWith("\r\n------x--\r\n")).toBe(true);
    expect(redactKeyedText(body(""))).toBe(body(""));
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

describe("redactKeyedText and redactCsvRecords", () => {
  it("masks the literals of credential-named keys in text that may not parse", () => {
    const out = redactKeyedText('{"user": "ada", "password": "hunter2hunter2", "pin": 12345678, "items": [');
    expect(out).toContain('"user": "ada"');
    expect(out).not.toContain("hunter2hunter2");
    expect(out).not.toContain("12345678");
  });

  it("masks the cells of credential-named columns", () => {
    const masked = (lines: string[], d: Delimiter) => redactCsvRecords(rawCsvRecords(lines.join("\n"), d), d);
    const lines = masked(["id,email,password,note", '1,a@x.co,"hunter, 2",ok', "2,b@x.co,s3cretpass,fine"], ",");
    expect(lines[0]).toBe("id,email,password,note");
    expect(lines.join("\n")).not.toMatch(/hunter|s3cretpass/);
    expect(lines[1]!.endsWith(",ok")).toBe(true);
    expect(lines[2]!.split(",")).toHaveLength(4);
    expect(masked(["a\tb", "1\t2"], "\t")).toEqual(["a\tb", "1\t2"]);
    expect(masked(["user\tsessionId", "ada\tabcdef123456"], "\t")[1]).not.toContain("abcdef123456");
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

  const csvText = (text: string, format: "csv" | "tsv" = "csv") =>
    renderDataContext({ url: `https://x.test/u.${format}`, format, contentType: `text/${format}`, text }, 60_000).text;

  it("masks the columns of a CSV split on semicolons or bars, like the viewer reads it", () => {
    for (const d of [";", "|"]) {
      const out = csvText([`user${d}password${d}name`, `ada${d}hunter2pw${d}Ada`, `bob${d}s3cretpass${d}Bob`].join("\n"));
      expect(out).toContain(`user${d}password${d}name`);
      expect(out).not.toMatch(/hunter2pw|s3cretpass/);
      expect(out).toMatch(/^ada.*Ada$/m);
    }
  });

  it("masks the columns after a quoted field that spans lines or a quote inside a text", () => {
    const spanning = csvText('user,note,password\nada,"first line\nsecond, line",hunter2pw\nbob,ok,s3cretpass\n');
    expect(spanning).toContain('ada,"first line\nsecond, line",');
    expect(spanning).not.toMatch(/hunter2pw|s3cretpass/);
    expect(csvText('password,note\n"hunter2pw\nline two",ok\n')).not.toMatch(/hunter2pw|line two/);
    expect(csvText('user,size,password\nada,5" pipe,hunter2pw\nbob,6,s3cretpass\n')).not.toMatch(/hunter2pw|s3cretpass/);
    // A quote never closed: read line by line.
    expect(csvText('user,password,note\nada,hunter2pw,"open\nbob,s3cretpass,ok\n')).not.toMatch(/hunter2pw|s3cretpass/);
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

describe("redactKeyedText: unquoted values", () => {
  it("masks the first pair of a form body, not only the pairs after & or ?", () => {
    const form = redactKeyedText("refresh_token=Zk3q9wXv8LmN2pQr7sTu&grant_type=refresh_token");
    expect(form).not.toContain("Zk3q9wXv8LmN2pQr7sTu");
    expect(form).toContain("grant_type=refresh_token");
    const login = redactKeyedText("password=hunter2xyz&username=bob");
    expect(login).not.toContain("hunter2xyz");
    expect(login).toContain("username=bob");
    expect(redactKeyedText("username=bob&password=hunter2xyz")).not.toContain("hunter2xyz");
  });

  it("masks unquoted YAML and .env values under credential-named keys", () => {
    const yaml = redactKeyedText("db:\n  user: bob\n  password: hunter2xyz\n  - token: abcdefghijkl\n");
    expect(yaml).not.toContain("hunter2xyz");
    expect(yaml).not.toContain("abcdefghijkl");
    expect(yaml).toContain("user: bob");
    const env = redactKeyedText("DB_HOST=localhost\nDB_PASSWORD=s3cr3tPassw0rd\nexport SECRET_KEY=9f8e7d6c5b4a3f2e\n");
    expect(env).not.toContain("s3cr3tPassw0rd");
    expect(env).not.toContain("9f8e7d6c5b4a3f2e");
    expect(env).toContain("DB_HOST=localhost");
  });

  it("masks the text of XML elements named like credentials", () => {
    const xml = redactKeyedText(
      "<login><user>bob</user><password>hunter2xyz</password><apiKey>live9f8e7d6c5b4a</apiKey><ns:access_token>Zk3q9wXv8LmN2pQr</ns:access_token><session><![CDATA[sess-abcdef123456]]></session></login>",
    );
    for (const secret of ["hunter2xyz", "live9f8e7d6c5b4a", "Zk3q9wXv8LmN2pQr", "sess-abcdef123456"]) expect(xml).not.toContain(secret);
    expect(xml).toContain("<user>bob</user>");
    expect(xml).toContain("<password>");
  });

  it("keeps GraphQL variable references and JSON objects readable", () => {
    expect(redactKeyedText("mutation {\n  login(\n    password: $password\n  )\n}")).toContain("password: $password");
    expect(redactKeyedText('{\n  "credentials": {\n    "user": "bob"\n  }\n}')).toContain('"user": "bob"');
  });
});

describe("redactJson: nesting and encoded strings", () => {
  it("masks objects nested under a credential-named key", () => {
    const out = JSON.stringify(redactJson({ credentials: { user: "bob", value: "hunter2xyz" }, auth: { bearer: "Zk3q9wXv8LmN2pQr7sTu" } }));
    expect(out).not.toContain("hunter2xyz");
    expect(out).not.toContain("Zk3q9wXv8LmN2pQr7sTu");
    expect(out).not.toContain('"bob"');
  });

  it("masks credentials inside a JSON-encoded string value", () => {
    const out = JSON.stringify(redactJson({ payload: JSON.stringify({ password: "hunter2xyz", user: "bob" }) }));
    expect(out).not.toContain("hunter2xyz");
    expect(out).toContain("bob");
  });
});

describe("lists of credentials", () => {
  it("masks the texts of keys such as api_keys and passwords, and keeps counts", () => {
    const secret = "Zk3q9wXv8LmN2pQr7sTu";
    const out = redactJson({ api_keys: [secret], user: { passwords: { old: secret } }, max_tokens: 4096, usage: { tokens: 512 } });
    expect(JSON.stringify(out)).not.toContain(secret);
    expect(out).toMatchObject({ max_tokens: 4096, usage: { tokens: 512 } });
    expect(redactKeyedText(`{"refreshTokens": "${secret}", "tokens": 512`)).toMatch(/^{"refreshTokens": "Zk3q…7sTu", "tokens": 512$/);
  });
});

describe("isSensitiveKey: descriptors of a credential", () => {
  it("does not mask counts, types, rates, timeouts and the like", () => {
    for (const k of [
      "token_count",
      "tokenCount",
      "pass_rate",
      "session_timeout",
      "sessionTTL",
      "token_type",
      "tokenType",
      "token-expires-in",
      "accessTokenExpiresAt",
      "password_min_length",
      "otp_length",
      "secret_name",
      "token_url",
      "auth_type",
    ])
      expect(isSensitiveKey(k), k).toBe(false);
    for (const k of ["session_id", "sessionId", "token", "access_token", "api_key", "apiKey", "secret", "password", "client_secret"])
      expect(isSensitiveKey(k), k).toBe(true);
  });

  it("keeps their values and types in a masked copy", () => {
    const out = redactJson({
      token_count: 512,
      pass_rate: 0.93,
      session_timeout: 30,
      token_type: "Bearer",
      access_token: "Zk3q9wXv8LmN2pQr7sTu",
    });
    expect(out).toMatchObject({ token_count: 512, pass_rate: 0.93, session_timeout: 30, token_type: "Bearer" });
    expect(JSON.stringify(out)).not.toContain("Zk3q9wXv8LmN2pQr7sTu");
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
