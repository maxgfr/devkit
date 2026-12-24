import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MOCK_MESSAGE, MOCKS_KEY, newMock, tabLogKey } from "../src/lib/mocks";
import { REDIRECT_TRACE } from "../src/lib/redirects";

// The service worker's listeners run against a stand-in for the whole extension API: every call resolves to
// undefined and is written down, every event keeps its listeners, and storage is a map.
const fake = vi.hoisted(() => {
  type Fn = (...args: unknown[]) => unknown;
  const calls: { path: string; args: unknown[] }[] = [];
  const listeners = new Map<string, Fn[]>();
  const stored: Record<string, Record<string, unknown>> = { local: {}, session: {} };
  const overrides = new Map<string, Fn>();
  for (const area of ["local", "session"]) {
    overrides.set(`storage.${area}.get`, async (key) => {
      const keys = typeof key === "string" ? [key] : Array.isArray(key) ? (key as string[]) : Object.keys(stored[area]!);
      return Object.fromEntries(keys.filter((k) => k in stored[area]!).map((k) => [k, stored[area]![k]]));
    });
    overrides.set(`storage.${area}.set`, async (values) => {
      Object.assign(stored[area]!, values);
    });
  }
  overrides.set("runtime.getURL", (path) => `chrome-extension://devkit${path}`);
  overrides.set("scripting.getRegisteredContentScripts", async () => []);
  const node = (path: string): unknown =>
    new Proxy(() => undefined, {
      get: (_t, key) => {
        if (typeof key !== "string" || key === "then") return undefined;
        const full = path ? `${path}.${key}` : key;
        if (key === "addListener") return (fn: Fn) => listeners.set(path, [...(listeners.get(path) ?? []), fn]);
        if (full === "runtime.id") return "devkit";
        return node(full);
      },
      apply: (_t, _self, args) => {
        calls.push({ path, args });
        const override = overrides.get(path);
        return override ? override(...args) : Promise.resolve(undefined);
      },
    });
  return { browser: node("") as never, calls, listeners, stored, overrides };
});
vi.mock("wxt/browser", () => ({ browser: fake.browser }));

const fire = (event: string, ...args: unknown[]) => (fake.listeners.get(event) ?? []).map((fn) => fn(...args));
const settle = () => new Promise((r) => setTimeout(r, 20));
/** Sends a runtime message and resolves with the first answer, or undefined when no listener answers. */
const send = (message: unknown, sender: unknown) =>
  new Promise((resolve) => {
    const kept = fire("runtime.onMessage", message, sender, resolve);
    if (!kept.includes(true)) setTimeout(() => resolve(undefined), 20);
  });

beforeAll(async () => {
  vi.stubGlobal("browser", fake.browser);
  const { default: background } = await import("../src/entrypoints/background");
  background.main();
});

beforeEach(() => {
  fake.calls.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
});

const PANEL = { id: "devkit", url: "chrome-extension://devkit/sidepanel.html" };

describe("API mocks", () => {
  it("answers devkit's own pages only: they attach the debugger to a tab", async () => {
    const message = { type: MOCK_MESSAGE, op: "status", tabId: 3 };
    expect(await send(message, { id: "devkit", tab: { id: 3 }, frameId: 0, url: "https://evil.example/" })).toBeUndefined();
    expect(await send(message, PANEL)).toMatchObject({ ok: true });
  });

  it("never sends a mocked call to the real server, even when Chrome refuses the mock", async () => {
    const tabId = 7;
    const commands = () =>
      fake.calls.filter((c) => c.path === "debugger.sendCommand" && String(c.args[1]).startsWith("Fetch.")).map((c) => c.args[1]);
    fire("storage.onChanged", { [MOCKS_KEY]: { newValue: [newMock({ match: "/orders", method: "DELETE" })] } }, "local");
    fake.overrides.set("debugger.sendCommand", async (_target, method) => {
      if (method === "Fetch.fulfillRequest") throw new Error("Invalid header");
    });
    try {
      expect(await send({ type: MOCK_MESSAGE, op: "start", tabId }, PANEL)).toMatchObject({ state: { on: true } });
      fake.calls.length = 0;
      const request = { url: "https://api.example/orders/1", method: "DELETE", headers: {} };
      fire("debugger.onEvent", { tabId }, "Network.requestWillBeSent", { requestId: "n1", type: "Fetch", request });
      fire("debugger.onEvent", { tabId }, "Fetch.requestPaused", { requestId: "f1", networkId: "n1", resourceType: "Fetch", request });
      await settle();
      expect(commands()).toEqual(["Fetch.fulfillRequest", "Fetch.failRequest"]);
      // What Chrome then reports does not hide why.
      fire("debugger.onEvent", { tabId }, "Network.loadingFailed", { requestId: "n1", errorText: "net::ERR_FAILED" });
      await vi.waitFor(() =>
        expect(fake.stored.session![tabLogKey(tabId)]).toMatchObject([{ outcome: "error", error: "Mock not served: Invalid header" }]),
      );
    } finally {
      fake.overrides.delete("debugger.sendCommand");
      await send({ type: MOCK_MESSAGE, op: "stop", tabId }, PANEL);
    }
  });
});

describe("steps recorder", () => {
  it("tells the side panel when the recording could not be saved", async () => {
    const op = { type: "devkit:recorder", op: "set", tabId: 5, state: { tabId: 5, recording: true, steps: [] } };
    expect(await send(op, PANEL)).toBe(true);
    const set = fake.overrides.get("storage.session.set")!;
    fake.overrides.set("storage.session.set", async () => {
      throw new Error("QUOTA_BYTES quota exceeded");
    });
    try {
      expect(await send({ ...op, state: { ...op.state } }, PANEL)).toBe(false);
    } finally {
      fake.overrides.set("storage.session.set", set);
    }
  });
});

describe("updating devkit", () => {
  it("removes from the disk the tokens and texts that earlier versions kept there", () => {
    const removed = () => fake.calls.filter((c) => c.path === "storage.local.remove").flatMap((c) => c.args[0]);
    fire("runtime.onInstalled", { reason: "install" });
    expect(removed()).toEqual([]);
    fire("runtime.onInstalled", { reason: "update" });
    expect(removed()).toEqual(expect.arrayContaining(["util.jwt", "util.json", "util.hash"]));
  });
});

describe("a tool asked for from a page", () => {
  it("is stored with the tab it was asked in, for a window pinned to that tab", async () => {
    const tab = { id: 5, windowId: 1, url: "https://a.example/" };
    await send({ type: "devkit:review-open", mode: "review" }, { id: "devkit", tab, frameId: 0, url: tab.url });
    expect(fake.stored.session!.pendingRoute).toMatchObject({ panel: "code-review", tab: 5 });
    fire("contextMenus.onClicked", { menuItemId: "devkit-headers" }, tab);
    expect(fake.stored.session!.pendingRoute).toMatchObject({ panel: "headers", tab: 5 });
  });
});

describe("toolbar badge", () => {
  const texts = (tabId: number) =>
    fake.calls
      .filter((c) => c.path === "action.setBadgeText" && (c.args[0] as { tabId: number }).tabId === tabId)
      .map((c) => (c.args[0] as { text: string }).text);
  const errors = (id: number, url: string, count: number) =>
    send({ type: "devkit:errors", count }, { id: "devkit", tab: { id, url }, url });

  it("keeps the production badge when errors come in after Chrome restarted the service worker", async () => {
    fake.stored.local!.envGroups = [
      {
        id: "g",
        name: "Shop",
        envs: [
          { label: "prod", origin: "https://shop.example", color: "#dc2626", danger: true },
          { label: "dev", origin: "http://localhost:3000", color: "#16a34a", danger: false },
        ],
      },
    ];
    // Nothing was seen of these tabs since the start of this worker: the page was already loaded.
    await errors(41, "https://shop.example/cart", 3);
    await errors(42, "http://localhost:3000/", 3);
    await settle();
    expect(texts(41)).toEqual([]);
    expect(texts(42)).toEqual(["3"]);
  });
});

describe("tracing a URL", () => {
  const page = (url: string) => new Response(`<title>${url}</title>`, { headers: { "content-type": "text/html" } });

  it("answers devkit's own pages only: a trace sends the user's cookies", async () => {
    const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => page(String(url)));
    const content = { id: "devkit", tab: { id: 7 }, frameId: 0, url: "https://evil.example/" };
    expect(await send({ type: REDIRECT_TRACE, url: "https://bank.example/" }, content)).toBeUndefined();
    expect(fetched).not.toHaveBeenCalled();
    expect(await send({ type: REDIRECT_TRACE, url: "https://bank.example/" }, PANEL)).toMatchObject({ chain: { source: "trace" } });
  });

  it("gives up on a response that never ends, and runs the next trace", async () => {
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const c = new AbortController();
      setTimeout(() => c.abort(new DOMException("timed out", "TimeoutError")), 10);
      return c.signal;
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      const res = page(String(url));
      if (String(url).includes("endless"))
        res.text = () => new Promise((_ok, fail) => init?.signal?.addEventListener("abort", () => fail(init.signal!.reason)));
      return res;
    });
    const answers = Promise.all(
      ["https://a.example/endless", "https://a.example/next"].map((url) => send({ type: REDIRECT_TRACE, url }, PANEL)),
    );
    const got = await Promise.race([answers, new Promise((r) => setTimeout(() => r("blocked"), 1000))]);
    expect(got).toMatchObject([{ chain: { hops: [{ error: "No complete answer after 25 s" }] } }, { chain: { hops: [{ status: 200 }] } }]);
  });
});
