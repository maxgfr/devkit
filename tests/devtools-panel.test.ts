import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { Entry } from "../src/ui/DevtoolsPanel";

const pending = new Map<string, (content: string, encoding: string) => void>();

const entry = (url: string): Entry =>
  ({
    request: { method: "GET", url, headers: [] },
    response: { status: 200, statusText: "OK", headers: [], content: { size: 10, mimeType: "text/plain" } },
    time: 12,
    startedDateTime: new Date(0).toISOString(),
    _resourceType: "fetch",
    getContent: (cb: (content: string, encoding: string) => void) => pending.set(url, cb),
  }) as never;

const listeners = () => ({ addListener: vi.fn(), removeListener: vi.fn() });

vi.mock("wxt/browser", () => ({
  browser: {
    devtools: {
      network: {
        getHAR: (cb: (har: { entries: Entry[] }) => void) =>
          cb({ entries: [entry("https://a.test/first"), entry("https://b.test/second")] }),
        onRequestFinished: listeners(),
        onNavigated: listeners(),
      },
    },
  },
}));

describe("DevTools panel", () => {
  it("ignores the body of a request read after another one was selected", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const { DevtoolsPanelApp } = await import("../src/ui/DevtoolsPanel");
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    act(() => root.render(createElement(DevtoolsPanelApp)));
    const row = (text: string) => Array.from(host.querySelectorAll("tr")).find((tr) => tr.textContent?.includes(text))!;

    act(() => row("a.test/first").click());
    act(() => row("b.test/second").click());
    // The first request's body arrives late, while the second is selected.
    act(() => pending.get("https://a.test/first")!("BODY OF THE FIRST REQUEST", ""));
    expect(host.textContent).toContain("GET https://b.test/second");
    expect(host.textContent).not.toContain("BODY OF THE FIRST REQUEST");

    act(() => pending.get("https://b.test/second")!("BODY OF THE SECOND REQUEST", ""));
    expect(host.textContent).toContain("BODY OF THE SECOND REQUEST");
    act(() => root.unmount());
    host.remove();
  });
});
