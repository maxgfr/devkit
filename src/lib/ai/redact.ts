// Masking credentials and personal data before anything is sent to a model: credential-named keys
// (`password`, `accessToken`, `sessionId`, `otp`…), the secrets the scanner finds, JWT and bearer
// shapes, and with `pii` e-mails, phones, IBANs and cards. Shared by the request (DevTools) and the
// data page (viewer) AI tools.
import { createRedactor, paramName } from "../bug-report";
import { maskPii } from "../datalayer";
import type { Delimiter } from "../formats/csv";
import { mask } from "../security/secrets";
import { setOwn } from "../utils/own";

// A digit may follow the word: `password1` and `password2` of a sign-up form.
const SENSITIVE_SEGMENT =
  /(^|_)(password|passwd|pwd|pass|passcode|passphrase|secret|token|apikey|api_key|access_key|private_key|client_secret|authorization|auth|session|sessionid|sid|cookie|credential|credentials|otp|totp|mfa_code|pin|cvv|cvc|iban|jwt|ssn)[1-9]?(_|$)/;
const snake = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase();

// A credential word followed by one of these describes the credential, it does not hold it:
// `token_count`, `pass_rate`, `session_timeout`, `token_type`, `accessTokenExpiresAt`.
const DESCRIPTOR_SUFFIX =
  /_(count|type|rate|timeout|ttl|expires|expires_in|expires_at|expiry|expiration|length|size|limit|max|min|enabled|required|url|uri|name)$/;

/** Whether a key names a credential (`password`, `accessToken`, `api_key`, `sessionId`, `otp`…). */
export const isSensitiveKey = (key: string): boolean => {
  const k = snake(key);
  return SENSITIVE_SEGMENT.test(k) && !DESCRIPTOR_SUFFIX.test(k);
};

// `api_keys: ["…"]`, `passwords`: lists of credentials. Texts only: `max_tokens: 4096` and `tokens: 512` are counts.
const SENSITIVE_PLURAL =
  /(^|_)(passwords|passcodes|passphrases|secrets|tokens|apikeys|api_keys|access_keys|private_keys|secret_keys|cookies|jwts)$/;
const isSensitiveList = (key: string): boolean => SENSITIVE_PLURAL.test(snake(key));

// JWT-shaped strings and bearer tokens, masked even when the secret scanner cannot decode them.
const JWT_LIKE = /(?<![\w-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![\w-])/g;
const BEARER = /\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{12,})/g;

// `variables=%7B%22password%22%3A…`, `next=https%3A%2F%2F…%3Ftoken%3D…`: a URL or form value that holds quotes or pairs.
const ENCODED_VALUE = /(=)((?:[\w.!~*()+/:,[\]{}@$-]|%[0-9A-Fa-f]{2})*%(?:22|3D)(?:[\w.!~*()+/:,[\]{}@$-]|%[0-9A-Fa-f]{2})*)/gi;

/** The value of `ENCODED_VALUE` with what it holds redacted, or as it is written when nothing is masked. */
function redactEncoded(value: string): string {
  let decoded: string;
  try {
    decoded = decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
  let json: unknown;
  try {
    json = JSON.parse(decoded);
  } catch {
    const out = redactKeyedText(decoded);
    return out === decoded ? value : encodeURIComponent(out);
  }
  const out = JSON.stringify(redactJson(json));
  return out === JSON.stringify(json) ? value : encodeURIComponent(out);
}

/** Masks the secrets the scanner, the credential-named URL parameters (encoded values too) and the JWT shape find in `text`. */
export function redactText(text: string): string {
  if (!text) return text;
  const decoded = text.replace(ENCODED_VALUE, (_all, eq: string, value: string) => `${eq}${redactEncoded(value)}`);
  return createRedactor(decoded)
    .redact(decoded)
    .replace(JWT_LIKE, (v) => mask(v))
    .replace(BEARER, (_w, scheme: string, v: string) => `${scheme} ${mask(v)}`);
}

export interface RedactOptions {
  /** Also mask personal data (e-mails, phones, IBANs, cards) in values and keys. */
  pii?: boolean;
}

const MAX_DEPTH = 64;
/** What is masked under a key: every value, the texts but not the numbers, or nothing by its name. */
type Masked = "all" | "texts" | false;

/**
 * A copy of a JSON value with: values under credential-named keys masked (strings and numbers, in
 * arrays and nested objects too), secrets and credential-named literals in every string (a
 * JSON-encoded payload, a form body) and key redacted, and with `pii` personal data masked in
 * values and keys. Keys like `__proto__` stay plain fields. Past 64 levels, values are dropped.
 */
export function redactJson(value: unknown, opts: RedactOptions = {}): unknown {
  const text = (s: string, key: string) => {
    const r = redactKeyedText(s);
    return opts.pii ? maskPii(r, key) : r;
  };
  // Keys repeat across the items of an array: each is masked once.
  const keys = new Map<string, { name: string; sensitive: Masked }>();
  const keyOf = (k: string) => {
    let known = keys.get(k);
    if (!known) {
      known = { name: text(k, ""), sensitive: isSensitiveKey(k) ? "all" : isSensitiveList(k) ? "texts" : false };
      keys.set(k, known);
    }
    return known;
  };
  const walk = (v: unknown, key: string, sensitive: Masked, depth: number): unknown => {
    if (typeof v === "string") return sensitive && v ? mask(v) : text(v, key);
    if (typeof v === "number" || typeof v === "bigint") {
      if (sensitive === "all") return mask(String(v));
      return opts.pii && typeof v === "number" ? maskPii(v, key) : v;
    }
    if (v === null || typeof v !== "object") return v;
    if (depth >= MAX_DEPTH) return "[… too deep]";
    if (Array.isArray(v)) return v.map((x) => walk(x, key, sensitive, depth + 1));
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      const known = keyOf(k);
      let name = known.name;
      // Two keys masked to the same text (two e-mail addresses): keep both.
      for (let n = 2; Object.hasOwn(out, name); n++) name = `${known.name} (${n})`;
      // Everything under a credential-named key is masked: `credentials: { value: "…" }`.
      setOwn(out, name, walk(x, k, known.sensitive === "all" ? "all" : sensitive || known.sensitive, depth + 1));
    }
    return out;
  };
  return walk(value, "", false, 0);
}

/** A masked value as a quoted literal, for text formats (JSON, GraphQL, YAML). */
const quoted = (raw: string) => JSON.stringify(mask(raw));

const unquote = (literal: string): string => {
  if (literal.startsWith('"""')) return literal.slice(3, -3);
  if (/^["']/.test(literal)) return literal.slice(1, -1);
  return literal;
};

// `name: "value"`, `"name": 123`, `name = 'value'`, `password: """block"""`: a credential-named key and its literal.
const KEY_LITERAL = /(["']?)([A-Za-z_$][\w$.-]*)\1(\s*[:=]\s*)("""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|-?\d[\w.+-]*)/g;

// `password: hunter2` (YAML), `DB_PASSWORD=…` (.env), `refresh_token=…&grant_type=…` (form body): a
// credential-named key with an unquoted value, at the start of a line or of a `?`, `&`, `;`, `#` pair.
// The name may be bracketed, percent-encoded or not: `user%5Bpassword%5D=…`.
// After `=` the value runs to the next pair; after `:`, to the end of the line.
const KEY_BARE =
  /(^[ \t]*(?:export[ \t]+|-[ \t]+)?|[?&;#])([A-Za-z_](?:[\w.[\]-]|%5[BD])*)(?:([ \t]*=[ \t]*)([^\s&;"'<>]+)|([ \t]*:[ \t]*)(?![\s"'])([^\r\n]+))/gm;
// Not a value to mask: a YAML block, flow collection, anchor, alias or tag, a `$variable`, null and booleans.
const NOT_A_VALUE = /^(?:[{[|>&*!]|\$[A-Za-z_{]|(?:null|~|true|false)\s*$)/i;

// `<password>hunter2</password>`, `<ns:access_token><![CDATA[…]]></ns:access_token>`: the text of an element named like a credential.
const XML_ELEMENT = /<([A-Za-z_][\w.-]*:)?([A-Za-z_][\w.-]*)(\s[^<>]*)?>(<!\[CDATA\[[\s\S]*?\]\]>|[^<]+)(<\/\1\2\s*>)/g;

// A field of a multipart form: its headers, a blank line, its value up to the next boundary.
const MULTIPART_FIELD =
  /(content-disposition:[ \t]*form-data;[^\r\n]*?\bname="([^"\r\n]*)"[^\r\n]*(?:\r?\n[^\r\n]+)*\r?\n\r?\n)([\s\S]*?)(?=\r?\n--|$(?![\s\S]))/gi;

/**
 * `text` (JSON, YAML, .env, XML, GraphQL or form-like text that may not parse) with the values of
 * credential-named keys masked (quoted and number literals, unquoted values at the start of a line
 * or pair, the text of XML elements), then redacted like `redactText`; with `pii`, personal data
 * masked too.
 */
export function redactKeyedText(text: string, opts: RedactOptions = {}): string {
  if (!text) return text;
  const keyed = text
    .replace(KEY_LITERAL, (all, q: string, name: string, sep: string, literal: string) =>
      isSensitiveKey(name) || (/^["']/.test(literal) && isSensitiveList(name)) ? `${q}${name}${q}${sep}${quoted(unquote(literal))}` : all,
    )
    .replace(KEY_BARE, (all, head: string, name: string, eq?: string, pair?: string, colon?: string, line?: string) => {
      const value = (pair ?? line ?? "").trimEnd();
      if (!isSensitiveKey(paramName(name)) || !value || NOT_A_VALUE.test(value)) return all;
      return `${head}${name}${eq ?? colon}${mask(value)}`;
    })
    .replace(XML_ELEMENT, (all, prefix = "", name: string, attrs = "", content: string, close: string) => {
      const inner = content.startsWith("<![CDATA[") ? content.slice(9, -3) : content;
      if (!isSensitiveKey(name) || !inner.trim()) return all;
      return `<${prefix}${name}${attrs}>${mask(inner.trim())}${close}`;
    })
    .replace(MULTIPART_FIELD, (all, head: string, name: string, value: string) =>
      value.trim() && isSensitiveKey(paramName(name)) ? `${head}${mask(value.trim())}` : all,
    );
  const out = redactText(keyed);
  return opts.pii ? maskPii(out) : out;
}

/* CSV and TSV */

/** The raw fields of one CSV line (quotes kept), split on `delimiter` outside quotes. */
function rawFields(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === '"') quoted = !quoted;
    if (c === delimiter && !quoted) {
      out.push(field);
      field = "";
    } else field += c;
  }
  out.push(field);
  return out;
}

const fieldValue = (raw: string) => {
  const t = raw.trim();
  return t.startsWith('"') && t.endsWith('"') && t.length >= 2 ? t.slice(1, -1).replace(/""/g, '"') : t;
};

/**
 * CSV or TSV lines (the first one the header) with the cells of credential-named columns masked.
 * Fields are split per line: a quoted field spanning lines is read as best it can be.
 */
export function redactCsvLines(lines: string[], delimiter: Delimiter): string[] {
  if (!lines.length) return lines;
  const header = rawFields(lines[0]!, delimiter).map(fieldValue);
  const sensitive = new Set(header.flatMap((h, i) => (isSensitiveKey(h) ? [i] : [])));
  if (!sensitive.size) return lines;
  return [
    lines[0]!,
    ...lines.slice(1).map((line) =>
      rawFields(line, delimiter)
        .map((raw, i) => {
          const v = fieldValue(raw);
          if (!sensitive.has(i) || !v) return raw;
          const m = mask(v);
          return m.includes(delimiter) || m.includes('"') ? `"${m.replace(/"/g, '""')}"` : m;
        })
        .join(delimiter),
    ),
  ];
}
