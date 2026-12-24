import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { PageProvider } from "../src/ui/page";
import { Cookies } from "../src/ui/panels/cache";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The page the panel looks at, and what the functions run in it answer. */
const world = vi.hoisted(() => ({
  tab: { id: 1, url: "https://a.test/", title: "A", windowId: 1 },
  run: (async () => undefined) as (tabId: number, name: string, args: unknown[]) => Promise<unknown>,
}));

vi.mock("../src/ui/hooks", async (original) => ({
  ...(await original<typeof import("../src/ui/hooks")>()),
  useActiveTab: () => ({ tab: world.tab, refresh: () => undefined }),
  useAccess: () => ({ access: "all", request: async () => true }),
}));
vi.mock("../src/lib/inject", async (original) => ({
  ...(await original<typeof import("../src/lib/inject")>()),
  runInTab: (tabId: number, func: { name: string }, args: unknown[] = []) => world.run(tabId, func.name, args),
}));

let host: HTMLElement;
let root: Root;

beforeEach(() => {
  fakeBrowser.reset();
  world.tab = { id: 1, url: "https://a.test/", title: "A", windowId: 1 };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

/** Draws the panel for `world.tab` and waits for what it reads. */
const draw = (panel: FunctionComponent) => act(async () => root.render(createElement(PageProvider, null, createElement(panel))));
const button = (text: string, within: ParentNode = host) =>
  Array.from(within.querySelectorAll("button")).find((b) => b.textContent?.trim() === text)!;
const click = (el: HTMLElement) => act(async () => el.click());
/** The list row that shows `text`. */
const row = (text: string) => Array.from(host.querySelectorAll("li")).find((li) => li.textContent?.includes(text))!;

describe("Cookies", () => {
  it("edits the cookie chosen last, and does not remove it when it is saved", async () => {
    const cookie = (name: string) => ({
      name,
      value: `${name}-value`,
      domain: "a.test",
      path: "/",
      hostOnly: true,
      session: true,
      storeId: "0",
    });
    const cookies = {
      getAll: vi.fn(async () => [cookie("first"), cookie("second")]),
      remove: vi.fn(async () => null),
      set: vi.fn(async (c) => c),
    };
    Object.assign(fakeBrowser, { cookies, permissions: { contains: async () => true } });
    await draw(Cookies);
    await click(button("Edit", row("first-value")));
    await click(button("Edit", row("second-value")));
    expect(host.querySelector("textarea")!.value).toBe("second-value");
    await click(button("Save"));
    expect(cookies.remove).not.toHaveBeenCalled();
    expect(cookies.set).toHaveBeenCalledWith(expect.objectContaining({ name: "second", value: "second-value" }));
  });
});
