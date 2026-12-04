// Messages between the data viewer's Ask AI drawer (data-ai.html, an extension page in an iframe of
// the viewer), the background and the viewer (a content script in the data page). Nothing goes
// through the page: the drawer asks the background, which relays to the viewer's content script.
// Light on purpose: the viewer's content script imports it.
import { setOwn } from "./utils/own";

/** Drawer → background: the document the viewer shows (answered only while the drawer is open). */
export const DATA_AI_CONTEXT = "devkit:data-ai:context";
/** Drawer → background: run a query in the viewer ("Run in viewer"). */
export const DATA_AI_APPLY = "devkit:data-ai:apply";
/** Drawer → background: close the drawer. */
export const DATA_AI_CLOSE = "devkit:data-ai:close";
/** Background → viewer content script: one of the three above, for the viewer whose drawer holds `nonce`. */
export const DATA_AI_VIEWER = "devkit:data-ai:viewer";

/** The drawer page, as served by the extension. */
export const DATA_AI_PAGE = "/data-ai.html";

/** Text the viewer sends at most; past it the text is cut and the value sampled. */
export const MAX_SNAPSHOT_CHARS = 2_000_000;

export type DataAiOp = "context" | "apply" | "close";

export interface DataAiRequest {
  type: typeof DATA_AI_CONTEXT | typeof DATA_AI_APPLY | typeof DATA_AI_CLOSE;
  /** The drawer's nonce, from its URL's hash: set by the viewer that opened it. */
  nonce: string;
  query?: string;
}

export interface DataAiViewerMessage {
  type: typeof DATA_AI_VIEWER;
  op: DataAiOp;
  nonce: string;
  query?: string;
}

/** What the drawer gets about the document. */
export interface DataSnapshot {
  url: string;
  format: string;
  contentType: string;
  text: string;
  value?: unknown;
  /** The text was cut at `MAX_SNAPSHOT_CHARS` and the value sampled. */
  truncated?: boolean;
  /** Length of the whole text, as served. */
  size: number;
}

export type ContextReply = { ok: true; snapshot: DataSnapshot } | { ok: false; error: string };
/** `truncated`: the query was too expensive and stopped early, so `count` is a lower bound. */
export type ApplyReply = { ok: true; count: number; truncated?: true } | { ok: false; error: string };
export type CloseReply = { ok: boolean; error?: string };

const OPS: Record<DataAiRequest["type"], DataAiOp> = {
  [DATA_AI_CONTEXT]: "context",
  [DATA_AI_APPLY]: "apply",
  [DATA_AI_CLOSE]: "close",
};

/** A nonce: 128 random bits, hex. */
export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

const isNonce = (n: unknown): n is string => typeof n === "string" && /^[0-9a-f]{32}$/.test(n);

export function isDataAiRequest(m: unknown): m is DataAiRequest {
  if (typeof m !== "object" || m === null) return false;
  const r = m as DataAiRequest;
  if (!Object.hasOwn(OPS, r.type) || !isNonce(r.nonce)) return false;
  return r.type !== DATA_AI_APPLY || typeof r.query === "string";
}

export function isDataAiViewerMessage(m: unknown): m is DataAiViewerMessage {
  if (typeof m !== "object" || m === null) return false;
  const r = m as DataAiViewerMessage;
  return r.type === DATA_AI_VIEWER && ["context", "apply", "close"].includes(r.op) && isNonce(r.nonce);
}

/** The background's relay of a drawer request to the viewer. */
export const viewerMessage = (r: DataAiRequest): DataAiViewerMessage => ({
  type: DATA_AI_VIEWER,
  op: OPS[r.type],
  nonce: r.nonce,
  ...(r.type === DATA_AI_APPLY ? { query: r.query } : {}),
});

/** The nonce in the drawer's URL hash (`#n=<nonce>`), or null. */
export function nonceFromHash(hash: string): string | null {
  const n = new URLSearchParams(hash.replace(/^#/, "")).get("n");
  return isNonce(n) ? n : null;
}

export interface SampleOptions {
  /** Items kept per array. */
  maxItems: number;
  /** Characters kept per string. */
  maxString: number;
  /** Depth past which values are replaced. */
  maxDepth: number;
  /** Members kept per object (all by default). */
  maxKeys?: number;
  /** Say what was dropped (`"… 95 more items"`, `"…(+1200 chars)"`); off to keep the shape of the data. */
  markers?: boolean;
}

/**
 * A copy of a JSON value with arrays cut to their first items, long strings cut and deep values
 * replaced. With `markers`, each cut is said in the data, for a model reading it.
 */
export function sampleValue(value: unknown, opts: SampleOptions): unknown {
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") {
      if (v.length <= opts.maxString) return v;
      return opts.markers ? `${v.slice(0, opts.maxString)}…(+${v.length - opts.maxString} chars)` : v.slice(0, opts.maxString);
    }
    if (v === null || typeof v !== "object") return v;
    if (depth >= opts.maxDepth) return opts.markers ? (Array.isArray(v) ? "[… deeper array]" : "{… deeper object}") : null;
    if (Array.isArray(v)) {
      const out = v.slice(0, opts.maxItems).map((x) => walk(x, depth + 1));
      const more = v.length - opts.maxItems;
      if (more > 0 && opts.markers) out.push(`… ${more} more item${more === 1 ? "" : "s"}`);
      return out;
    }
    const out: Record<string, unknown> = {};
    const entries = Object.entries(v as Record<string, unknown>);
    const keep = opts.maxKeys ?? entries.length;
    // Own data properties: a "__proto__" key of the JSON stays a field (`out[k] =` would set the prototype).
    for (const [k, x] of entries.slice(0, keep)) setOwn(out, k, walk(x, depth + 1));
    const more = entries.length - keep;
    if (more > 0 && opts.markers) setOwn(out, "…", `${more} more member${more === 1 ? "" : "s"}`);
    return out;
  };
  return walk(value, 0);
}

/** A snapshot small enough to send: the text cut at `max` characters, the value sampled then. */
export function capSnapshot(s: Omit<DataSnapshot, "size" | "truncated">, max = MAX_SNAPSHOT_CHARS): DataSnapshot {
  const size = s.text.length;
  if (size <= max) return { ...s, size };
  return {
    ...s,
    text: s.text.slice(0, max),
    ...(s.value !== undefined ? { value: sampleValue(s.value, { maxItems: 200, maxString: 2000, maxDepth: 16 }) } : {}),
    truncated: true,
    size,
  };
}
