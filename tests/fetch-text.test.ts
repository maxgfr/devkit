import { describe, expect, it, vi } from "vitest";
import {
  FETCH_TEXT_MESSAGE,
  fetchSameOrigin,
  handleFetchText,
  isFetchTextRequest,
  isLocalNetworkHost,
  isTextContentType,
  MAX_FETCH_BYTES,
  verifiedPageOrigin,
} from "../src/lib/fetch-text";

const respond = (body: BodyInit | null, init: ResponseInit = {}) =>
  vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(body, init)) as unknown as typeof fetch &
    ReturnType<typeof vi.fn>;

describe("handleFetchText", () => {
  it("fetches http(s) text without cookies, following redirects, with a timeout", async () => {
    const fetcher = respond('{"a":1}', { headers: { "content-type": "application/json" } });
    expect(await handleFetchText("https://api.test/a.json", null, fetcher)).toEqual({ ok: true, text: '{"a":1}' });
    const init = fetcher.mock.calls[0]![1] as RequestInit;
    expect(fetcher.mock.calls[0]![0]).toBe("https://api.test/a.json");
    expect(init.credentials).toBe("omit");
    expect(init.redirect).toBe("follow");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("refuses other schemes and invalid URLs without fetching", async () => {
    const fetcher = respond("x");
    for (const url of ["file:///etc/passwd", "chrome://settings", "javascript:alert(1)", "data:text/plain,x", "not a url"]) {
      const r = await handleFetchText(url, null, fetcher);
      expect(r.ok, url).toBe(false);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("reports HTTP errors and non-text responses", async () => {
    expect(await handleFetchText("https://api.test/", null, respond("no", { status: 404, statusText: "Not Found" }))).toEqual({
      ok: false,
      error: "The server answered 404 Not Found.",
    });
    const image = await handleFetchText("https://api.test/x.png", null, respond("png", { headers: { "content-type": "image/png" } }));
    expect(image).toEqual({ ok: false, error: "Not a text document (image/png)." });
  });

  it("decodes the body in the charset the response declares", async () => {
    const latin1 = new Uint8Array([0x7b, 0x22, 0x6e, 0x22, 0x3a, 0x22, 0xe9, 0x22, 0x7d]); // {"n":"é"} in ISO-8859-1
    const declared = await handleFetchText(
      "https://api.test/l1",
      null,
      respond(latin1, { headers: { "content-type": 'application/json; charset="iso-8859-1"' } }),
    );
    expect(declared).toEqual({ ok: true, text: '{"n":"é"}' });
    const unknown = await handleFetchText(
      "https://api.test/u",
      null,
      respond(new TextEncoder().encode('{"n":"é"}'), { headers: { "content-type": "application/json; charset=nope" } }),
    );
    expect(unknown).toEqual({ ok: true, text: '{"n":"é"}' });
  });

  it("cancels the body of answers it does not read", async () => {
    for (const init of [{ status: 500 }, { headers: { "content-type": "image/png" } }]) {
      const cancel = vi.fn();
      const body = new ReadableStream<Uint8Array>({ pull: () => undefined, cancel });
      expect((await handleFetchText("https://api.test/x", null, respond(body, init))).ok).toBe(false);
      expect(cancel).toHaveBeenCalled();
    }
  });

  it("caps the size by Content-Length and while reading", async () => {
    const declared = await handleFetchText(
      "https://api.test/big",
      null,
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
    const streamed = await handleFetchText("https://api.test/stream", null, respond(stream, { headers: { "content-type": "text/plain" } }));
    expect(streamed.ok).toBe(false);
  });

  it("turns network errors and timeouts into messages", async () => {
    const failing = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    expect(await handleFetchText("https://down.test/", null, failing)).toEqual({ ok: false, error: "Could not fetch it: Failed to fetch" });
    const timeout = vi.fn(async () => {
      throw new DOMException("signal timed out", "TimeoutError");
    }) as unknown as typeof fetch;
    expect(await handleFetchText("https://slow.test/", null, timeout)).toEqual({ ok: false, error: "No answer within 15 s." });
  });
});

describe("local network hosts", () => {
  const LOCAL = [
    "http://localhost/",
    "http://localhost./x",
    "http://api.localhost:8080/",
    "http://127.0.0.1/",
    "http://127.1/",
    "http://2130706433/",
    "http://0177.0.0.1/",
    "http://0x7f.0.0.1/",
    "http://0.0.0.0/",
    "http://0/",
    "http://10.1.2.3/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.168.1.1/admin",
    "http://100.64.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::1]/",
    "http://[::]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:a9fe:a9fe]/",
    "http://[0:0:0:0:0:ffff:c0a8:101]/",
    "http://[fc00::1]/",
    "http://[fd12:3456::1]/",
    "http://[fe80::1]/",
    "http://intranet/",
    "http://router./status",
    "http://printer.local/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://router.home.arpa/",
    "http://nas.lan/",
    "http://wiki.corp/",
  ];
  const PUBLIC = [
    "https://api.test/",
    "https://example.com/",
    "http://8.8.8.8/",
    "http://172.32.0.1/",
    "http://100.128.0.1/",
    "http://11.0.0.1/",
    "http://[2606:4700::1111]/",
    "http://[::ffff:8.8.8.8]/",
    "https://localhost.example.com/",
  ];

  it("recognizes loopback, private, link-local and localhost hosts in every IP form", () => {
    for (const url of LOCAL) expect(isLocalNetworkHost(new URL(url).hostname), url).toBe(true);
    for (const url of PUBLIC) expect(isLocalNetworkHost(new URL(url).hostname), url).toBe(false);
    expect(isLocalNetworkHost("::1")).toBe(true);
    expect(isLocalNetworkHost("2130706433")).toBe(true);
  });

  it("refuses local hosts for a public page, without fetching", async () => {
    const fetcher = respond("{}", { headers: { "content-type": "application/json" } });
    for (const url of LOCAL) {
      expect(await handleFetchText(url, "https://evil.test", fetcher), url).toEqual({
        ok: false,
        error: expect.stringMatching(/local network/),
      });
      expect((await handleFetchText(url, null, fetcher)).ok, url).toBe(false);
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect((await handleFetchText("https://api.test/a", "https://evil.test", fetcher)).ok).toBe(true);
  });

  it("allows local hosts for a page that is itself on the local network", async () => {
    const fetcher = respond("{}", { headers: { "content-type": "application/json" } });
    expect((await handleFetchText("http://127.0.0.1:4000/other", "http://localhost:4000", fetcher)).ok).toBe(true);
    expect((await handleFetchText("http://192.168.1.10/a.json", "http://10.0.0.2:3000", fetcher)).ok).toBe(true);
  });

  it("does not hand back the answer of a redirect to a local host", async () => {
    const fetcher = vi.fn(async () => {
      const res = new Response("secret", { headers: { "content-type": "text/plain" } });
      Object.defineProperty(res, "url", { value: "http://169.254.169.254/latest/meta-data/" });
      return res;
    }) as unknown as typeof fetch;
    expect(await handleFetchText("https://redirect.test/", "https://evil.test", fetcher)).toEqual({
      ok: false,
      error: expect.stringMatching(/local network/),
    });
  });

  it("takes the page origin from the sender, refusing a message that claims another", () => {
    expect(verifiedPageOrigin("http://localhost:4000", { origin: "http://localhost:4000", url: "http://localhost:4000/a" })).toBe(
      "http://localhost:4000",
    );
    expect(verifiedPageOrigin("http://localhost:4000", { origin: "https://evil.test", url: "https://evil.test/" })).toBeNull();
    expect(verifiedPageOrigin(undefined, { url: "https://site.test/data.json" })).toBe("https://site.test");
    expect(verifiedPageOrigin("http://localhost", { url: "https://site.test/data.json" })).toBeNull();
    expect(verifiedPageOrigin(undefined, {})).toBeNull();
    expect(verifiedPageOrigin(undefined, { origin: "null" })).toBeNull();
  });

  it("reads the origin of a sandboxed page (opaque origin) from its URL", () => {
    const sender = { origin: "null", url: "https://raw.githubusercontent.com/o/r/main/data.json" };
    expect(verifiedPageOrigin("https://raw.githubusercontent.com", sender)).toBe("https://raw.githubusercontent.com");
    expect(verifiedPageOrigin("http://localhost", sender)).toBeNull();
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
