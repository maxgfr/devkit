import { type CspPolicy, parseCsp } from "./security/csp";

export type Level = "good" | "warn" | "bad" | "info";

export interface Check {
  id: string;
  label: string;
  level: Level;
  detail: string;
}

export interface HeaderFetch {
  status: number;
  url: string;
  redirected: boolean;
  headers: Record<string, string>;
  ms: number;
}

/** Fetches `url` again from devkit and returns what the server answers (Set-Cookie stays hidden by the browser). */
export async function fetchHeaders(url: string, init: RequestInit = {}): Promise<HeaderFetch> {
  const start = performance.now();
  const res = await fetch(url, { method: "GET", credentials: "include", cache: "no-store", redirect: "follow", ...init });
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    headers[k] = v;
  });
  res.body?.cancel().catch(() => undefined);
  return { status: res.status, url: res.url, redirected: res.redirected, headers, ms: Math.round(performance.now() - start) };
}

const lower = (headers: Record<string, string>) => Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));

/** What the policy leaves open. With several policies the browser applies all of them: an issue counts when each has it. */
function cspIssues(policies: CspPolicy[]): string[] {
  const values = (p: CspPolicy, ...names: string[]) => {
    for (const name of names) {
      const found = p.directives.find((d) => d.name === name);
      if (found) return found.values.map((v) => v.toLowerCase());
    }
    return null;
  };
  const every = (test: (p: CspPolicy) => boolean) => policies.length > 0 && policies.every(test);
  // Scripts follow default-src when there is no script-src.
  const script = (p: CspPolicy) => values(p, "script-src", "default-src") ?? [];
  // With these, browsers ignore 'unsafe-inline'.
  const NONCED = /^'(nonce-|sha(256|384|512)-|strict-dynamic')/;
  const issues: string[] = [];
  if (every((p) => script(p).includes("'unsafe-inline'") && !script(p).some((v) => NONCED.test(v)))) issues.push("'unsafe-inline' scripts");
  if (every((p) => script(p).includes("'unsafe-eval'"))) issues.push("'unsafe-eval'");
  if (every((p) => !values(p, "script-src", "default-src"))) issues.push("no default-src or script-src");
  if (every((p) => script(p).includes("*") || Boolean(values(p, "default-src")?.includes("*")))) issues.push("wildcard source");
  if (every((p) => !values(p, "object-src", "default-src")?.includes("'none'"))) issues.push("object-src not 'none'");
  if (every((p) => !values(p, "frame-ancestors"))) issues.push("no frame-ancestors");
  return issues;
}

/** Who may frame the page. Browsers ignore X-Frame-Options when the policy has frame-ancestors, and any value but these two. */
function framing(policies: CspPolicy[], xfo: string | undefined): [Level, string] {
  const ancestors = policies.flatMap((p) => p.directives.filter((d) => d.name === "frame-ancestors"));
  if (ancestors.length) {
    const open = ancestors.every((d) => d.values.some((v) => /^(\*|https?:(\/\/\*)?)$/i.test(v)));
    const text = `CSP frame-ancestors ${ancestors.map((d) => d.values.join(" ")).join(", ")}`;
    return open ? ["bad", `${text}: the page can be framed by any site`] : ["good", text];
  }
  if (!xfo) return ["bad", "Missing: the page can be framed by any site"];
  const known = xfo.split(",").every((v) => /^(deny|sameorigin)$/i.test(v.trim()));
  if (known) return ["good", `X-Frame-Options: ${xfo}`];
  return ["bad", `X-Frame-Options: ${xfo}: browsers ignore this value, any site can frame the page`];
}

/** Security checks over response headers, in the spirit of securityheaders.com. */
export function securityReport(raw: Record<string, string>, url: string): { checks: Check[]; grade: string; score: number } {
  const h = lower(raw);
  const checks: Check[] = [];
  const https = url.startsWith("https:");
  const add = (id: string, label: string, level: Level, detail: string) => checks.push({ id, label, level, detail });

  checks.push(
    https
      ? { id: "https", label: "HTTPS", level: "good", detail: "Served over TLS" }
      : { id: "https", label: "HTTPS", level: "bad", detail: "Served in clear text" },
  );

  const hsts = h["strict-transport-security"];
  if (!https) add("hsts", "Strict-Transport-Security", "info", "Only meaningful over HTTPS");
  else if (!hsts) add("hsts", "Strict-Transport-Security", "bad", "Missing: browsers may reach the site over HTTP first");
  else {
    const maxAge = Number(/max-age=(\d+)/i.exec(hsts)?.[1] ?? 0);
    add(
      "hsts",
      "Strict-Transport-Security",
      maxAge >= 15552000 ? "good" : "warn",
      maxAge >= 15552000 ? hsts : `max-age ${maxAge}s is under 6 months: ${hsts}`,
    );
  }

  const csp = h["content-security-policy"];
  const policies = parseCsp(csp ?? "");
  const cspRo = h["content-security-policy-report-only"];
  if (!csp)
    add(
      "csp",
      "Content-Security-Policy",
      cspRo ? "warn" : "bad",
      cspRo ? "Report-only: nothing is enforced" : "Missing: no protection against injected scripts",
    );
  else {
    const issues = cspIssues(policies);
    add("csp", "Content-Security-Policy", issues.length ? "warn" : "good", issues.length ? `Weak: ${issues.join(", ")}` : "Enforced");
  }

  add("framing", "Clickjacking (X-Frame-Options / frame-ancestors)", ...framing(policies, h["x-frame-options"]));

  const xcto = h["x-content-type-options"];
  add("nosniff", "X-Content-Type-Options", xcto?.toLowerCase() === "nosniff" ? "good" : "warn", xcto ? xcto : "Missing: set it to nosniff");

  const rp = h["referrer-policy"];
  add(
    "referrer",
    "Referrer-Policy",
    rp ? (/unsafe-url|no-referrer-when-downgrade/.test(rp) ? "warn" : "good") : "warn",
    rp ?? "Missing: the browser default (strict-origin-when-cross-origin) applies",
  );

  const pp = h["permissions-policy"];
  add("permissions", "Permissions-Policy", pp ? "good" : "info", pp ? pp.slice(0, 160) : "Not set: features follow the browser defaults");

  const coop = h["cross-origin-opener-policy"];
  add("coop", "Cross-Origin-Opener-Policy", coop ? "good" : "info", coop ?? "Not set");
  const corp = h["cross-origin-resource-policy"];
  add("corp", "Cross-Origin-Resource-Policy", corp ? "good" : "info", corp ?? "Not set");

  const leaks = ["server", "x-powered-by", "x-aspnet-version", "x-aspnetmvc-version"].filter((k) => h[k] && /\d/.test(h[k]!));
  add(
    "leak",
    "Version disclosure",
    leaks.length ? "warn" : "good",
    leaks.length ? leaks.map((k) => `${k}: ${h[k]}`).join(" · ") : "No server version in headers",
  );

  const acao = h["access-control-allow-origin"];
  if (acao === "*" && h["access-control-allow-credentials"] === "true") add("cors", "CORS", "bad", "Allow-Origin * with credentials");
  else if (acao) add("cors", "CORS", acao === "*" ? "warn" : "info", `Access-Control-Allow-Origin: ${acao}`);

  const weights: Record<Level, number> = { good: 1, warn: 0.5, bad: 0, info: 1 };
  const scored = checks.filter((c) => c.level !== "info");
  const score = Math.round((scored.reduce((s, c) => s + weights[c.level], 0) / Math.max(1, scored.length)) * 100);
  const grade = score >= 90 ? "A" : score >= 75 ? "B" : score >= 60 ? "C" : score >= 45 ? "D" : score >= 30 ? "E" : "F";
  return { checks, grade, score };
}

/** Caching checks for the document response. */
export function cachingReport(raw: Record<string, string>): Check[] {
  const h = lower(raw);
  const out: Check[] = [];
  const cc = h["cache-control"];
  out.push({
    id: "cache-control",
    label: "Cache-Control",
    level: cc ? "info" : "warn",
    detail: cc ?? "Missing: caches pick their own heuristics",
  });
  if (h.etag || h["last-modified"])
    out.push({
      id: "validators",
      label: "Validators",
      level: "good",
      detail: [h.etag && `ETag ${h.etag}`, h["last-modified"] && `Last-Modified ${h["last-modified"]}`].filter(Boolean).join(" · "),
    });
  else out.push({ id: "validators", label: "Validators", level: "warn", detail: "No ETag or Last-Modified: no cheap revalidation" });
  if (h.age) out.push({ id: "age", label: "Age", level: "info", detail: `${h.age}s in a shared cache` });
  const hit = ["x-cache", "cf-cache-status", "x-vercel-cache", "x-nextjs-cache", "x-cache-status"].find((k) => h[k]);
  if (hit) out.push({ id: "cdn", label: "CDN cache", level: /hit/i.test(h[hit]!) ? "good" : "info", detail: `${hit}: ${h[hit]}` });
  const enc = h["content-encoding"];
  out.push({ id: "compression", label: "Compression", level: enc ? "good" : "warn", detail: enc ?? "None: enable gzip, br or zstd" });
  if (h.vary) out.push({ id: "vary", label: "Vary", level: "info", detail: h.vary });
  return out;
}

/** Response headers whose name or value contains `query` (case-insensitive), sorted by name. */
export function filterHeaders(raw: Record<string, string>, query: string): [string, string][] {
  const q = query.trim().toLowerCase();
  return Object.entries(raw)
    .sort(([a], [b]) => a.localeCompare(b))
    .filter(([k, v]) => !q || k.toLowerCase().includes(q) || v.toLowerCase().includes(q));
}

/** The Headers panel as a report for people (Copy report): status, grade, the checks and every header. */
export function headersTextReport(f: HeaderFetch): string {
  const sec = securityReport(f.headers, f.url);
  const mark: Record<Level, string> = { bad: "✕", warn: "▲", info: "ⓘ", good: "✓" };
  const checks = (list: Check[]) => list.map((c) => `- ${mark[c.level]} ${c.label}: ${c.detail}`).join("\n");
  const raw = filterHeaders(f.headers, "");
  return [
    `# Response headers: ${f.url}`,
    `HTTP ${f.status}${f.redirected ? " (redirected)" : ""} · ${f.ms} ms · security grade ${sec.grade} (${sec.score}/100)`,
    `## Security headers\n\n${checks(sec.checks)}`,
    `## Caching & delivery\n\n${checks(cachingReport(f.headers))}`,
    `## Response headers (${raw.length})\n\n${raw.map(([k, v]) => `${k}: ${v}`).join("\n")}`,
  ].join("\n\n");
}
