import { describe, expect, it } from "vitest";
import { cachingReport, filterHeaders, headersTextReport, securityReport } from "../src/lib/headers";

describe("response headers list", () => {
  const f = {
    status: 200,
    url: "https://ex.com/",
    redirected: false,
    ms: 42,
    headers: { server: "nginx", "content-type": "text/html", vary: "Accept" },
  };
  it("filters by name or value", () => {
    expect(filterHeaders(f.headers, "").map(([k]) => k)).toEqual(["content-type", "server", "vary"]);
    expect(filterHeaders(f.headers, "NGINX")).toEqual([["server", "nginx"]]);
    expect(filterHeaders(f.headers, "type")).toEqual([["content-type", "text/html"]]);
  });
  it("writes a report for people", () => {
    const md = headersTextReport(f);
    expect(md).toMatch(/^# Response headers: https:\/\/ex.com\/\n\nHTTP 200 · 42 ms · security grade [A-F]/);
    expect(md).toContain("## Response headers (3)\n\ncontent-type: text/html\nserver: nginx\nvary: Accept");
    expect(md).toContain("## Caching & delivery");
  });
});

describe("security headers", () => {
  it("grades a hardened response A", () => {
    const r = securityReport(
      {
        "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
        "Content-Security-Policy": "default-src 'self'; script-src 'self' 'nonce-abc'; object-src 'none'; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Permissions-Policy": "camera=()",
        "Cross-Origin-Opener-Policy": "same-origin",
        server: "nginx",
      },
      "https://example.com/",
    );
    expect(r.grade).toBe("A");
    expect(r.checks.filter((c) => c.level === "bad")).toEqual([]);
  });

  it("flags missing and weak headers", () => {
    const r = securityReport(
      { "content-security-policy": "script-src * 'unsafe-inline' 'unsafe-eval'", server: "Apache/2.4.1", "x-powered-by": "PHP/8.1" },
      "https://example.com/",
    );
    const byId = Object.fromEntries(r.checks.map((c) => [c.id, c]));
    expect(byId.hsts!.level).toBe("bad");
    expect(byId.csp!.detail).toMatch(/unsafe-inline.*unsafe-eval.*wildcard/);
    expect(byId.framing!.level).toBe("bad");
    expect(byId.leak!.detail).toMatch(/Apache\/2\.4\.1/);
    expect(r.score).toBeLessThan(60);
  });

  it("reads the policy the way the browser applies it", () => {
    const check = (headers: Record<string, string>, id: string) =>
      securityReport(headers, "https://example.com/").checks.find((c) => c.id === id)!;
    const csp = (value: string) => check({ "content-security-policy": value }, "csp");
    // default-src is what scripts follow when there is no script-src.
    expect(csp("default-src 'self' 'unsafe-inline' 'unsafe-eval'; object-src 'none'; frame-ancestors 'none'")).toMatchObject({
      level: "warn",
      detail: "Weak: 'unsafe-inline' scripts, 'unsafe-eval'",
    });
    // A nonce turns 'unsafe-inline' off; an unsafe style is not an unsafe script.
    expect(csp("script-src 'nonce-a' 'unsafe-inline'; style-src 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'").level).toBe(
      "good",
    );
    // Two policies: both apply.
    expect(csp("default-src *; frame-ancestors 'none', script-src 'self'; object-src 'none'").level).toBe("good");

    const framed = (headers: Record<string, string>) => check(headers, "framing").level;
    expect(framed({ "content-security-policy": "frame-ancestors *" })).toBe("bad");
    // X-Frame-Options is ignored next to frame-ancestors, and ALLOW-FROM everywhere.
    expect(framed({ "content-security-policy": "frame-ancestors *", "x-frame-options": "DENY" })).toBe("bad");
    expect(framed({ "x-frame-options": "ALLOW-FROM https://a.example" })).toBe("bad");
    expect(framed({ "content-security-policy": "frame-ancestors 'self'" })).toBe("good");
    expect(framed({ "x-frame-options": "SAMEORIGIN" })).toBe("good");
  });

  it("marks plain http as bad", () => {
    expect(securityReport({}, "http://example.com/").checks[0]).toMatchObject({ id: "https", level: "bad" });
  });

  it("reads caching headers", () => {
    const c = cachingReport({ "cache-control": "max-age=60", etag: '"x"', "cf-cache-status": "HIT", "content-encoding": "br" });
    expect(c.find((x) => x.id === "cdn")!.level).toBe("good");
    expect(c.find((x) => x.id === "compression")!.detail).toBe("br");
  });
});
