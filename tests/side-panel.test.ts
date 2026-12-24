import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { ACTIONS } from "../src/lib/actions";
import { PENDING_ROUTE_KEY } from "../src/lib/panels";
import { SidePanelApp } from "../src/ui/SidePanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLElement;

beforeEach(() => {
  fakeBrowser.reset();
  const event = { addListener: () => undefined, removeListener: () => undefined };
  Object.assign(fakeBrowser, {
    permissions: { contains: async () => true, onAdded: event, onRemoved: event },
    sidePanel: { open: vi.fn(async () => undefined) },
  });
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  at("");
});

/** The panel's address: `?tab=5` for the window popped out for tab 5. */
const at = (search: string) => history.replaceState(null, "", `/sidepanel.html${search}`);
const open = () => act(async () => root.render(createElement(SidePanelApp)));
const pending = async () => (await fakeBrowser.storage.session.get(PENDING_ROUTE_KEY))[PENDING_ROUTE_KEY];
/** What the panel shows: the current tool of its navigation. */
const shown = () => host.querySelector('.subnav [aria-pressed="true"]')?.textContent;

describe("a route waiting for a panel", () => {
  const tab = { id: 5, url: "https://a.test/", title: "A", windowId: 1 } as never;
  const measure = ACTIONS.find((a) => a.id === "measure-distances")!;

  it("asked from the side panel or a menu, is not taken by a window pinned to a tab", async () => {
    await measure.run({ tab } as never);
    at("?tab=5");
    await open();
    expect(await pending()).toMatchObject({ panel: "measure" });
    expect(shown()).not.toMatch(/Measure/);
  });

  it("asked from a pinned window, opens there and nowhere else", async () => {
    at("?tab=5");
    await measure.run({ tab } as never);
    at("");
    await open();
    expect(await pending()).toMatchObject({ panel: "measure" });
    act(() => root.unmount());
    root = createRoot(host);
    at("?tab=5");
    await open();
    expect(await pending()).toBeUndefined();
    expect(shown()).toMatch(/Measure/);
  });

  it("asked from the side panel, opens in the side panel", async () => {
    await measure.run({ tab } as never);
    await open();
    expect(await pending()).toBeUndefined();
    expect(shown()).toMatch(/Measure/);
  });
});
