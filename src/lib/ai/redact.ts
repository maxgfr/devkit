// Masking credentials and personal data before anything is sent to a model: credential-named keys
// (`password`, `accessToken`, `sessionId`, `otp`…), the secrets the scanner finds, JWT and bearer
// shapes, and with `pii` e-mails, phones, IBANs and cards. Shared by the request (DevTools) and the
// data page (viewer) AI tools.
import { createRedactor } from "../bug-report";
import { maskPii } from "../datalayer";
import { mask } from "../security/secrets";
import { setOwn } from "../utils/own";

const SENSITIVE_SEGMENT =
  /(^|_)(password|passwd|pwd|pass|passcode|passphrase|secret|token|apikey|api_key|access_key|private_key|client_secret|authorization|auth|session|sessionid|sid|cookie|credential|credentials|otp|totp|mfa_code|pin|cvv|cvc|iban|jwt|ssn)(_|$)/;
const snake = (key: string) =>
  key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toLowerCase();

/** Whether a key names a credential (`password`, `accessToken`, `api_key`, `sessionId`, `otp`…). */
export const isSensitiveKey = (key: string): boolean => SENSITIVE_SEGMENT.test(snake(key));

// JWT-shaped strings and bearer tokens, masked even when the secret scanner cannot decode them.
const JWT_LIKE = /(?<![\w-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?![\w-])/g;
const BEARER = /\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]{12,})/g;

/** Masks the secrets the scanner, the credential-named URL parameters and the JWT shape find in `text`. */
export function redactText(text: string): string {
  if (!text) return text;
  return createRedactor(text)
    .redact(text)
    .replace(JWT_LIKE, (v) => mask(v))
    .replace(BEARER, (_w, scheme: string, v: string) => `${scheme} ${mask(v)}`);
}

export interface RedactOptions {
  /** Also mask personal data (e-mails, phones, IBANs, cards) in values and keys. */
  pii?: boolean;
}

const MAX_DEPTH = 64;

/**
 * A copy of a JSON value with: values under credential-named keys masked (strings and numbers, in
 * arrays too), secrets in every string and key redacted, and with `pii` personal data masked in
 * values and keys. Keys like `__proto__` stay plain fields. Past 64 levels, values are dropped.
 */
export function redactJson(value: unknown, opts: RedactOptions = {}): unknown {
  const text = (s: string, key: string) => {
    const r = redactText(s);
    return opts.pii ? maskPii(r, key) : r;
  };
  // Keys repeat across the items of an array: each is masked once.
  const keys = new Map<string, { name: string; sensitive: boolean }>();
  const keyOf = (k: string) => {
    let known = keys.get(k);
    if (!known) {
      known = { name: text(k, ""), sensitive: isSensitiveKey(k) };
      keys.set(k, known);
    }
    return known;
  };
  const walk = (v: unknown, key: string, sensitive: boolean, depth: number): unknown => {
    if (typeof v === "string") return sensitive && v ? mask(v) : text(v, key);
    if (typeof v === "number" || typeof v === "bigint") {
      if (sensitive) return mask(String(v));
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
      setOwn(out, name, walk(x, k, known.sensitive, depth + 1));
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

/**
 * `text` (JSON, YAML, GraphQL or form-like text that may not parse) with the string and number
 * literals of credential-named keys masked, then redacted like `redactText`; with `pii`, personal
 * data masked too.
 */
export function redactKeyedText(text: string, opts: RedactOptions = {}): string {
  if (!text) return text;
  const keyed = text.replace(KEY_LITERAL, (all, q: string, name: string, sep: string, literal: string) =>
    isSensitiveKey(name) ? `${q}${name}${q}${sep}${quoted(unquote(literal))}` : all,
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
export function redactCsvLines(lines: string[], delimiter: "," | "\t"): string[] {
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
