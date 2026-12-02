import { describe, expect, it, vi } from "vitest";
import {
  FETCH_TEXT_MESSAGE,
  fetchSameOrigin,
  handleFetchText,
  isFetchTextRequest,
  isTextContentType,
  MAX_FETCH_BYTES,
} from "../src/lib/fetch-text";

const respond = (body: BodyInit | null, init: ResponseInit = {}) =>
  vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(body, init)) as unknown as typeof fetch &
    ReturnType<typeof vi.fn>;

describe("handleFetchText", () => {
  it("fetches http(s) text without cookies, following redirects, with a timeout", async () => {
    const fetcher = respond('{"a":1}', { headers: { "content-type": "application/json" } });
    expect(await handleFetchText("https://api.test/a.json", fetcher)).toEqual({ ok: true, text: '{"a":1}' });
    const init = fetcher.mock.calls[0]![1] as RequestInit;
    expect(fetcher.mock.calls[0]![0]).toBe("https://api.test/a.json");
    expect(init.credentials).toBe("omit");
    expect(init.redirect).toBe("follow");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses other schemes and invalid URLs without fetching", async () => {
    const fetcher = respond("x");
    for (const url of ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "data:text/plain,x", "not a url"]) {
      const r = await handleFetchText(url, fetcher);
      expect(r.ok, url).toBe(false);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reports HTTP errors and non-text responses", async () => {
    expect(await handleFetchText("https://api.test/", respond("no", { status: 404, statusText: "Not Found" }))).toEqual({
      ok: false,
      error: "The server answered 404 Not Found.",
    });
    const image = await handleFetchText("https://api.test/x.png", respond("png", { headers: { "content-type": "image/png" } }));
    expect(image).toEqual({ ok: false, error: "Not a text document (image/png)." });
  });

  it("caps the size by Content-Length and while reading", async () => {
    const declared = await handleFetchText(
      "https://api.test/big",
      respond("{}", { headers: { "content-type": "application/json", "content-length": String(MAX_FETCH_BYTES + 1) } }),
    );
    expect(declared.ok).toBe(false);
    expect(!declared.ok && declared.error).toMatch(/larger than 10 MB/);
    const chunk = new Uint8Array(1024 * 1024).fill(0x61);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ > 11) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const streamed = await handleFetchText("https://api.test/stream", respond(stream, { headers: { "content-type": "text/plain" } }));
    expect(streamed.ok).toBe(false);
  });

  it("turns network errors and timeouts into messages", async () => {
    const failing = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await handleFetchText("https://down.test/", failing)).toEqual({ ok: false, error: "Could not fetch it: Failed to fetch" });
    const timeout = vi.fn(async () => {
      throw new DOMException("signal timed out", "TimeoutError");
    }) as unknown as typeof fetch;
    expect(await handleFetchText("https://slow.test/", timeout)).toEqual({ ok: false, error: "No answer within 15 s." });
  });
});

describe("fetchSameOrigin and helpers", () => {
  it("sends the page's cookies", async () => {
    const fetcher = respond("a: 1", { headers: { "content-type": "text/yaml" } });
    expect(await fetchSameOrigin("https://site.test/data.yaml", fetcher)).toEqual({ ok: true, text: "a: 1" });
    expect((fetcher.mock.calls[0]![1] as RequestInit).credentials).toBe("include");
  });

  it("recognizes text content types and the request message", () => {
    for (const t of [
      "application/json",
      "text/csv; charset=utf-8",
      "application/ld+json",
      "application/x-ndjson",
      "application/yaml",
      null,
      "",
    ])
      expect(isTextContentType(t), String(t)).toBe(true);
    for (const t of ["image/png", "application/octet-stream", "application/pdf", "video/mp4"]) expect(isTextContentType(t), t).toBe(false);
    expect(isFetchTextRequest({ type: FETCH_TEXT_MESSAGE, url: "https://a.test/" })).toBe(true);
    expect(isFetchTextRequest({ type: FETCH_TEXT_MESSAGE })).toBe(false);
    expect(isFetchTextRequest(null)).toBe(false);
  });
});
