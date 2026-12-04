import { base64Decode } from "./encode";

export interface DecodedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signature: string;
  claims: { name: string; value: string }[];
  expired: boolean | null;
}

const TIME_CLAIMS = ["exp", "iat", "nbf", "auth_time", "updated_at"];

/** Decodes a JWT without verifying it (the key is not known here). */
export function decodeJwt(token: string, now = Date.now()): DecodedJwt {
  const parts = token
    .trim()
    .replace(/^Bearer\s+/i, "")
    .split(".");
  if (parts.length < 2) throw new Error("A JWT has three parts separated by dots");
  const parse = (part: string, what: string) => {
    let value: unknown;
    try {
      value = JSON.parse(base64Decode(part));
    } catch {
      throw new Error(`The ${what} is not base64url JSON`);
    }
    // Both parts are JSON objects: null, a string, a number or an array is not a JWT.
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`The ${what} is not base64url JSON`);
    return value as Record<string, unknown>;
  };
  const header = parse(parts[0]!, "header");
  const payload = parse(parts[1]!, "payload");
  // A claim too large (or too small) for a Date is skipped: toISOString would throw on it.
  const claims = TIME_CLAIMS.filter((c) => typeof payload[c] === "number").flatMap((c) => {
    const date = new Date((payload[c] as number) * 1000);
    return Number.isNaN(date.getTime()) ? [] : [{ name: c, value: `${date.toISOString()} (${relative(date.getTime() - now)})` }];
  });
  const exp = typeof payload.exp === "number" ? payload.exp * 1000 : null;
  return { header, payload, signature: parts[2] ?? "", claims, expired: exp === null ? null : exp < now };
}

export function relative(ms: number): string {
  const abs = Math.abs(ms);
  const units: [number, string][] = [
    [86400000 * 365, "year"],
    [86400000 * 30, "month"],
    [86400000, "day"],
    [3600000, "hour"],
    [60000, "minute"],
    [1000, "second"],
  ];
  for (const [size, name] of units) {
    if (abs >= size) {
      const n = Math.round(abs / size);
      return ms < 0 ? `${n} ${name}${n > 1 ? "s" : ""} ago` : `in ${n} ${name}${n > 1 ? "s" : ""}`;
    }
  }
  return "now";
}

export interface JwtCheck {
  id: string;
  label: string;
  level: "good" | "warn" | "bad" | "info";
  detail: string;
}

/** Local checks on a decoded token: algorithm, lifetime and key-location header fields. The signature is never checked. */
export function jwtChecks(jwt: Pick<DecodedJwt, "header" | "payload">, now = Date.now()): JwtCheck[] {
  const out: JwtCheck[] = [];
  const add = (id: string, label: string, level: JwtCheck["level"], detail: string) => out.push({ id, label, level, detail });
  const alg = typeof jwt.header.alg === "string" ? jwt.header.alg : null;
  if (alg === null) add("alg", "Algorithm", "bad", "No alg in the header.");
  else if (alg.toLowerCase() === "none") add("alg", "Algorithm", "bad", "alg is none: the token is not signed, servers must reject it.");
  else if (/^HS/i.test(alg))
    add("alg", "Algorithm", "info", `${alg}: a shared secret (HMAC), so whoever can verify the token can also sign one.`);
  else add("alg", "Algorithm", "good", `${alg}: asymmetric signature.`);
  for (const k of ["jku", "x5u", "jwk"])
    if (k in jwt.header)
      add(
        `header-${k}`,
        `Header ${k}`,
        "warn",
        `The key comes from the token itself (${k}): servers must ignore it or pin it to known keys.`,
      );
  const time = (c: string) => (typeof jwt.payload[c] === "number" ? (jwt.payload[c] as number) * 1000 : null);
  const exp = time("exp");
  const iat = time("iat");
  const nbf = time("nbf");
  if (exp === null) add("exp", "Expiry", "warn", "No exp claim: the token never expires.");
  else if (exp < now) add("exp", "Expiry", "bad", `Expired ${relative(exp - now)}.`);
  else add("exp", "Expiry", "good", `Expires ${relative(exp - now)}.`);
  if (nbf !== null && nbf > now) add("nbf", "Not before", "warn", `Not valid yet: usable ${relative(nbf - now)}.`);
  if (iat !== null && iat > now + 60_000) add("iat", "Issued at", "warn", `Issued in the future (${relative(iat - now)}): clock skew?`);
  if (exp !== null && iat !== null && exp - iat > 86_400_000)
    add("lifetime", "Lifetime", "info", `Valid for ${Math.round((exp - iat) / 3_600_000)} hours: long for an access token.`);
  return out;
}
