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
}

export const isFetchTextRequest = (m: unknown): m is FetchTextRequest =>
  typeof m === "object" &&
  m !== null &&
  (m as FetchTextRequest).type === FETCH_TEXT_MESSAGE &&
  typeof (m as FetchTextRequest).url === "string";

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

/** Reads a response body as UTF-8 text, failing past `max` bytes (by Content-Length, then while streaming). */
async function readCapped(res: Response, max: number): Promise<FetchTextResult> {
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return { ok: false, error: `The response is larger than ${mb(max)}.` };
  if (!res.body) {
    const text = await res.text();
    return text.length > max ? { ok: false, error: `The response is larger than ${mb(max)}.` } : { ok: true, text };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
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
async function fetchText(url: string, credentials: RequestCredentials, fetcher: typeof fetch): Promise<FetchTextResult> {
  const target = httpUrl(url);
  if (typeof target === "string") return { ok: false, error: target };
  try {
    const res = await fetcher(target.href, {
      credentials,
      redirect: "follow",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: "application/json, text/*;q=0.9, */*;q=0.5" },
    });
    if (!res.ok) return { ok: false, error: `The server answered ${res.status}${res.statusText ? ` ${res.statusText}` : ""}.` };
    const type = res.headers.get("content-type");
    if (!isTextContentType(type)) return { ok: false, error: `Not a text document (${type}).` };
    return await readCapped(res, MAX_FETCH_BYTES);
  } catch (error) {
    return { ok: false, error: describe(error) };
  }
}

/**
 * The background's handler for `devkit:fetch-text`: fetches any http(s) URL without cookies
 * (`credentials: "omit"`), so a page cannot use it to read another site as the user.
 */
export function handleFetchText(url: string, fetcher: typeof fetch = fetch): Promise<FetchTextResult> {
  return fetchText(url, "omit", fetcher);
}

/** From a content script: the page's own origin with its cookies. */
export function fetchSameOrigin(url: string, fetcher: typeof fetch = fetch): Promise<FetchTextResult> {
  return fetchText(url, "include", fetcher);
}
