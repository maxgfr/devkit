// Fetching a document's text for the data viewer's Diff tool. Same-origin URLs are fetched by the
// page's content script with the page's cookies (`fetchSameOrigin`); other origins go through the
// background (`devkit:fetch-text` → `handleFetchText`), without cookies.

/** Message the data viewer sends the background for a cross-origin URL. */
export const FETCH_TEXT_MESSAGE = "devkit:fetch-text";
export const MAX_FETCH_BYTES = 10 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 15_000;

export type FetchTextResult = { ok: true; text: string } | { ok: false; error: string };

export interface FetchTextRequest {
  type: typeof FETCH_TEXT_MESSAGE;
  url: string;
  /** The origin of the page asking: the background checks it against the sender before using it. */
  pageOrigin?: string;
}

export const isFetchTextRequest = (m: unknown): m is FetchTextRequest =>
  typeof m === "object" &&
  m !== null &&
  (m as FetchTextRequest).type === FETCH_TEXT_MESSAGE &&
  typeof (m as FetchTextRequest).url === "string" &&
  ((m as FetchTextRequest).pageOrigin === undefined || typeof (m as FetchTextRequest).pageOrigin === "string");

/* Local network hosts */

/** IPv4 ranges a web page should not reach through the extension: [first octets as a number, prefix length]. */
const LOCAL_V4: [number, number][] = [
  [0x00000000, 8], // 0.0.0.0/8, "this network" (0.0.0.0 reaches the machine itself)
  [0x0a000000, 8], // 10/8, private
  [0x64400000, 10], // 100.64/10, carrier-grade NAT
  [0x7f000000, 8], // 127/8, loopback
  [0xa9fe0000, 16], // 169.254/16, link-local (cloud metadata endpoints)
  [0xac100000, 12], // 172.16/12, private
  [0xc0000000, 24], // 192.0.0/24, IETF protocol assignments
  [0xc0a80000, 16], // 192.168/16, private
  [0xc6120000, 15], // 198.18/15, benchmarking
  [0xe0000000, 3], // 224/3, multicast and reserved, broadcast included
];

function v4Number(host: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
}

const isLocalV4 = (n: number) => LOCAL_V4.some(([base, bits]) => n >>> (32 - bits) === base >>> (32 - bits));

/** The 8 hextets of a canonical IPv6 address (as the URL parser writes it, brackets removed), or null. */
function v6Hextets(host: string): number[] | null {
  if (!host.includes(":")) return null;
  const [head, tail, extra] = host.split("::");
  if (extra !== undefined) return null;
  const words = (s: string | undefined): number[] | null => {
    if (!s) return [];
    const out: number[] = [];
    for (const w of s.split(":")) {
      const v4 = v4Number(w);
      if (v4 !== null) out.push(v4 >>> 16, v4 & 0xffff);
      else if (/^[0-9a-f]{1,4}$/i.test(w)) out.push(Number.parseInt(w, 16));
      else return null;
    }
    return out;
  };
  const a = words(head);
  const b = words(tail);
  if (!a || !b) return null;
  if (tail === undefined) return a.length === 8 ? a : null;
  const fill = 8 - a.length - b.length;
  return fill < 1 ? null : [...a, ...Array<number>(fill).fill(0), ...b];
}

function isLocalV6(h: number[]): boolean {
  const zeros = (from: number, to: number) => h.slice(from, to).every((x) => x === 0);
  if (zeros(0, 8)) return true; // ::, unspecified
  if (zeros(0, 7) && h[7] === 1) return true; // ::1, loopback
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::a.b.c.d): judged by their IPv4 address.
  const embedded = ((h[6]! << 16) | h[7]!) >>> 0;
  if (zeros(0, 5) && (h[5] === 0xffff || h[5] === 0)) return isLocalV4(embedded);
  if (h[0] === 0x64 && h[1] === 0xff9b && zeros(2, 6)) return isLocalV4(embedded);
  if ((h[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7, unique local
  if ((h[0]! & 0xffc0) === 0xfe80) return true; // fe80::/10, link-local
  if ((h[0]! & 0xffc0) === 0xfec0) return true; // fec0::/10, site-local (deprecated)
  return (h[0]! & 0xff00) === 0xff00; // ff00::/8, multicast
}

/**
 * Name suffixes reserved for, or conventionally used on, local networks (mDNS, home routers, cloud
 * metadata endpoints such as `metadata.google.internal`). None is a public top-level domain.
 */
const LOCAL_SUFFIXES = [".local", ".internal", ".home.arpa", ".lan", ".intranet", ".localdomain", ".corp", ".home"];

/**
 * Whether a host is on the local machine or network: localhost and *.localhost, single-label names
 * and local-only suffixes (`.local`, `.internal`, `.home.arpa`, `.lan`…), loopback, private,
 * carrier-grade NAT, link-local and other special IPv4 ranges, and their IPv6 counterparts
 * (IPv4-mapped addresses included). Decimal, octal and hex IPv4 forms (`2130706433`, `0177.0.0.1`)
 * are read as the URL parser reads them.
 */
export function isLocalNetworkHost(host: string): boolean {
  let name = host.trim().toLowerCase();
  if (!name) return false;
  try {
    // The URL parser canonicalizes IPv4 (decimal, octal, hex, short forms) and IPv6 hosts.
    name = new URL(`http://${name.includes(":") && !name.startsWith("[") ? `[${name}]` : name}/`).hostname;
  } catch {
    return false;
  }
  name = name.replace(/\.+$/, "");
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  if (name.startsWith("[") && name.endsWith("]")) {
    const h = v6Hextets(name.slice(1, -1));
    return h ? isLocalV6(h) : true;
  }
  const v4 = v4Number(name);
  if (v4 !== null) return isLocalV4(v4);
  // Names only a local resolver answers: single-label names (`intranet`, `router`) and local-only suffixes.
  return !name.includes(".") || LOCAL_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/**
 * The origin of the page that sent a message, taken from the browser's `sender` (not from the
 * message), or null when the message claims another one or the sender has none.
 */
export function verifiedPageOrigin(claimed: string | undefined, sender: { origin?: string; url?: string }): string | null {
  // A page sandboxed by its CSP (raw.githubusercontent.com does it) has an opaque origin, "null": its URL
  // still tells where it is.
  let origin = sender.origin === "null" ? undefined : sender.origin;
  if (!origin && sender.url) {
    try {
      origin = new URL(sender.url).origin;
    } catch {
      origin = undefined;
    }
  }
  if (!origin || origin === "null") return null;
  return claimed === undefined || claimed === origin ? origin : null;
}

/**
 * Whether a page on `pageOrigin` may have the background fetch `target`: always for public hosts;
 * for local network hosts only when the page itself is on one (a developer working locally), so a
 * public page cannot use the extension to reach the user's router, localhost services or cloud
 * metadata endpoints. DNS rebinding (a public name that resolves to a private address) is out of
 * scope: the background cannot see the address a name resolves to.
 */
export function mayReach(target: URL, pageOrigin: string | null): boolean {
  if (!isLocalNetworkHost(target.hostname)) return true;
  if (!pageOrigin) return false;
  try {
    return isLocalNetworkHost(new URL(pageOrigin).hostname);
  } catch {
    return false;
  }
}

const LOCAL_REFUSED = "devkit does not fetch local network addresses for a page that is not on the local network itself.";

const mb = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/** The URL when it is http(s), else an error message. */
function httpUrl(url: string): URL | string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "Not a valid URL.";
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "Only http and https URLs can be fetched.";
  return parsed;
}

/** Content types read as text: text/*, JSON, XML, YAML, CSV, NDJSON, JavaScript; a missing type is allowed. */
export function isTextContentType(contentType: string | null): boolean {
  const type = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (!type) return true;
  return (
    type.startsWith("text/") ||
    /[/+](json|xml|yaml|x-yaml|csv|x-ndjson|ndjson|jsonl|json-seq|javascript|ecmascript)$/.test(type) ||
    /^application\/(x-)?(yaml|ndjson|jsonl|csv)$/.test(type)
  );
}

/** A decoder for the charset the response declares; UTF-8 when it declares none, or one the browser does not know. */
function decoderFor(contentType: string | null): TextDecoder {
  const charset = /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(contentType ?? "")?.[1];
  if (charset) {
    try {
      return new TextDecoder(charset);
    } catch {
      // An unknown label: UTF-8.
    }
  }
  return new TextDecoder();
}

/** Reads a response body as text in its declared charset, failing past `max` bytes (by Content-Length, then while streaming). */
async function readCapped(res: Response, max: number): Promise<FetchTextResult> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => undefined);
    return { ok: false, error: `The response is larger than ${mb(max)}.` };
  }
  const decoder = decoderFor(res.headers.get("content-type"));
  if (!res.body) {
    const text = decoder.decode(await res.arrayBuffer());
    return text.length > max ? { ok: false, error: `The response is larger than ${mb(max)}.` } : { ok: true, text };
  }
  const reader = res.body.getReader();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return { ok: false, error: `The response is larger than ${mb(max)}.` };
    }
    text += decoder.decode(value, { stream: true });
  }
  return { ok: true, text: text + decoder.decode() };
}

function describe(error: unknown): string {
  if (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError"))
    return `No answer within ${FETCH_TIMEOUT_MS / 1000} s.`;
  return `Could not fetch it: ${error instanceof Error ? error.message : String(error)}`;
}

/** Fetches `url` as text: http(s) only, redirects followed, a text content type, 10 MB at most, 15 s at most. */
async function fetchText(
  url: string,
  credentials: RequestCredentials,
  fetcher: typeof fetch,
  allowed: (target: URL) => boolean = () => true,
): Promise<FetchTextResult> {
  const target = httpUrl(url);
  if (typeof target === "string") return { ok: false, error: target };
  if (!allowed(target)) return { ok: false, error: LOCAL_REFUSED };
  try {
    const res = await fetcher(target.href, {
      credentials,
      redirect: "follow",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: "application/json, text/*;q=0.9, */*;q=0.5" },
    });
    // A redirect to a local address: the request went out (the background cannot follow redirects one by
    // one), but its answer is not handed back.
    let final: URL | null = null;
    try {
      final = res.url ? new URL(res.url) : null;
    } catch {
      final = null;
    }
    if (final && !allowed(final)) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, error: LOCAL_REFUSED };
    }
    // Answers not read are cancelled, so the rest of their body is not downloaded.
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, error: `The server answered ${res.status}${res.statusText ? ` ${res.statusText}` : ""}.` };
    }
    const type = res.headers.get("content-type");
    if (!isTextContentType(type)) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, error: `Not a text document (${type}).` };
    }
    return await readCapped(res, MAX_FETCH_BYTES);
  } catch (error) {
    return { ok: false, error: describe(error) };
  }
}

/**
 * The background's handler for `devkit:fetch-text`: fetches an http(s) URL without cookies
 * (`credentials: "omit"`), so a page cannot use it to read another site as the user. Local network
 * hosts (see `mayReach`) are fetched only for a page on the local network itself: `pageOrigin` must
 * come from the message's sender, checked with `verifiedPageOrigin`, never from the message alone.
 */
export function handleFetchText(url: string, pageOrigin: string | null, fetcher: typeof fetch = fetch): Promise<FetchTextResult> {
  return fetchText(url, "omit", fetcher, (target) => mayReach(target, pageOrigin));
}

/** From a content script: the page's own origin with its cookies. */
export function fetchSameOrigin(url: string, fetcher: typeof fetch = fetch): Promise<FetchTextResult> {
  return fetchText(url, "include", fetcher);
}
