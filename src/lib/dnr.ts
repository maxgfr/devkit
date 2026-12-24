import { browser, type Browser } from "wxt/browser";

type DnrRule = Browser.declarativeNetRequest.Rule;

export type RuleKind = "header" | "redirect" | "block" | "cors";

interface Base {
  id: string;
  enabled: boolean;
  name: string;
  /** DNR urlFilter syntax: `||example.com/api/`, `*://*.cdn.com/*` (`*` and `|` anchors). */
  match: string;
}

export interface HeaderRule extends Base {
  kind: "header";
  target: "request" | "response";
  operation: "set" | "append" | "remove";
  header: string;
  value: string;
}
export interface RedirectRule extends Base {
  kind: "redirect";
  /** Regex replacement when `match` is a regex (`regex: true`), else the full destination URL. */
  to: string;
  regex: boolean;
}
export interface BlockRule extends Base {
  kind: "block";
}
export interface CorsRule extends Base {
  kind: "cors";
  origin: string;
}

export type NetRule = HeaderRule | RedirectRule | BlockRule | CorsRule;

/** A rule that names no resource type leaves the page itself (`main_frame`) out: list them all. */
export const ALL_TYPES = [
  "main_frame",
  "sub_frame",
  "stylesheet",
  "script",
  "image",
  "font",
  "object",
  "xmlhttprequest",
  "ping",
  "csp_report",
  "media",
  "websocket",
  "webtransport",
  "webbundle",
  "other",
] as const;
/**
 * For the CORS rule. `*` never covers Authorization, and stands for nothing at all in a request with credentials:
 * the usual headers are named next to it.
 */
const CORS_REQUEST_HEADERS =
  "*, Authorization, Accept, Cache-Control, Content-Type, If-Match, If-None-Match, Range, X-API-Key, X-CSRF-Token, X-Requested-With, X-XSRF-Token";
const CORS_RESPONSE_HEADERS = "*, Content-Disposition, Content-Range, ETag, Link, Location, Retry-After, X-Request-Id, X-Total-Count";
const SUB_TYPES = ALL_TYPES.filter((t) => t !== "main_frame");

/** Turns devkit's rules into DNR dynamic rules, numbered from 1 in list order. */
export function toDnrRules(rules: NetRule[]): DnrRule[] {
  const out: DnrRule[] = [];
  rules.forEach((rule, i) => {
    if (!rule.enabled || !rule.match.trim()) return;
    const id = i + 1;
    const regex = rule.kind === "redirect" && rule.regex;
    const condition = { ...(regex ? { regexFilter: rule.match } : { urlFilter: rule.match }), resourceTypes: [...ALL_TYPES] };
    switch (rule.kind) {
      case "header": {
        const info = {
          header: rule.header.trim().toLowerCase(),
          operation: rule.operation,
          ...(rule.operation === "remove" ? {} : { value: rule.value }),
        };
        out.push({
          id,
          priority: 2,
          condition,
          action: { type: "modifyHeaders", [rule.target === "request" ? "requestHeaders" : "responseHeaders"]: [info] },
        } as DnrRule);
        break;
      }
      case "redirect":
        out.push({
          id,
          priority: 3,
          condition: { ...condition, resourceTypes: [...SUB_TYPES, "main_frame"] },
          action: { type: "redirect", redirect: regex ? { regexSubstitution: rule.to } : { url: rule.to } },
        } as DnrRule);
        break;
      case "block":
        out.push({ id, priority: 4, condition: { ...condition, resourceTypes: [...SUB_TYPES] }, action: { type: "block" } } as DnrRule);
        break;
      case "cors":
        out.push({
          id,
          priority: 2,
          condition: { ...condition, resourceTypes: ["xmlhttprequest", "other", "font", "script", "image", "media"] },
          action: {
            type: "modifyHeaders",
            responseHeaders: [
              { header: "access-control-allow-origin", operation: "set", value: rule.origin || "*" },
              { header: "access-control-allow-methods", operation: "set", value: "GET, POST, PUT, PATCH, DELETE, OPTIONS" },
              { header: "access-control-allow-headers", operation: "set", value: CORS_REQUEST_HEADERS },
              { header: "access-control-expose-headers", operation: "set", value: CORS_RESPONSE_HEADERS },
              ...(rule.origin && rule.origin !== "*"
                ? [{ header: "access-control-allow-credentials", operation: "set", value: "true" }]
                : []),
            ],
          },
        } as DnrRule);
        break;
    }
  });
  return out;
}

/** What makes a rule unusable, before Chrome refuses it. */
export function ruleProblem(rule: NetRule): string | null {
  if (!rule.match.trim()) return "Set a URL filter";
  if (rule.kind === "redirect" && rule.regex) {
    try {
      new RegExp(rule.match);
    } catch {
      return "The regex does not compile";
    }
    if (!rule.to) return "Set the substitution (\\1 for the first group)";
  }
  if (rule.kind === "redirect" && !rule.regex && !/^https?:\/\//.test(rule.to)) return "The destination must be an absolute http(s) URL";
  if (rule.kind === "header" && !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(rule.header.trim())) return "Invalid header name";
  return null;
}

export const RULES_KEY = "netRules";

/** The rules a value holds (a file, the storage), every field with its type; null when it is no list of rules. */
export function readRules(value: unknown): NetRule[] | null {
  if (!Array.isArray(value)) return null;
  const rules: NetRule[] = [];
  for (const item of value as Record<string, unknown>[]) {
    const kind = item?.kind;
    if (kind !== "header" && kind !== "redirect" && kind !== "block" && kind !== "cors") return null;
    const rule = newRule(kind) as unknown as Record<string, unknown>;
    for (const key of Object.keys(rule)) if (typeof item[key] === typeof rule[key]) rule[key] = item[key];
    if (kind === "header") {
      if (rule.target !== "request" && rule.target !== "response") return null;
      if (rule.operation !== "set" && rule.operation !== "append" && rule.operation !== "remove") return null;
    }
    rules.push(rule as unknown as NetRule);
  }
  return rules;
}

/** The rules of a file: like `readRules`, null too when one has no URL filter. It would replace a rule in use and do nothing. */
export const readRuleFile = (value: unknown): NetRule[] | null =>
  Array.isArray(value) && value.every((item) => typeof item?.match === "string") ? readRules(value) : null;

export async function loadRules(): Promise<NetRule[]> {
  const { [RULES_KEY]: rules } = await browser.storage.local.get(RULES_KEY);
  return readRules(rules) ?? [];
}

/** Replaces every dynamic rule in Chrome with these, then saves them: rules Chrome refuses are not kept as if they applied. */
export async function saveRules(rules: NetRule[]): Promise<void> {
  const existing = await browser.declarativeNetRequest.getDynamicRules();
  await browser.declarativeNetRequest.updateDynamicRules({ removeRuleIds: existing.map((r) => r.id), addRules: toDnrRules(rules) });
  await browser.storage.local.set({ [RULES_KEY]: rules });
}

export function newRule(kind: RuleKind): NetRule {
  const base = { id: crypto.randomUUID(), enabled: true, name: "", match: "" };
  switch (kind) {
    case "header":
      return { ...base, kind, target: "request", operation: "set", header: "", value: "" };
    case "redirect":
      return { ...base, kind, to: "", regex: false };
    case "block":
      return { ...base, kind };
    case "cors":
      return { ...base, kind, origin: "*" };
  }
}
