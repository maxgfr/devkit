import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { PageProvider } from "../src/ui/page";
import { Cookies, Storage } from "../src/ui/panels/cache";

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

describe("Storage", () => {
  const areas = new Map<string, Map<string, string>>();
  const area = (tabId: number, kind: unknown) => {
    const id = `${tabId} ${new URL(world.tab.url).host} ${kind}`;
    return areas.get(id) ?? areas.set(id, new Map()).get(id)!;
  };
  beforeEach(() => {
    areas.clear();
    world.run = async (tabId, name, [kind, op, key, value]) => {
      const s = area(tabId, kind);
      if (name === "readStorage") return Array.from(s, ([k, v]) => ({ key: k, value: v }));
      if (op === "set") s.set(key as string, value as string);
      return undefined;
    };
  });
  const goTo = async (tab: Partial<typeof world.tab>) => {
    world.tab = { ...world.tab, ...tab };
    await draw(Storage);
  };

  it("does not save the value being edited into another tab, site or area", async () => {
    area(1, "local").set("cart", "of site A");
    await draw(Storage);
    await click(button("Edit", row("cart")));
    expect(host.querySelector("textarea")!.value).toBe("of site A");
    await goTo({ id: 2 });
    expect(host.querySelector("textarea")).toBeNull();
    await goTo({ id: 1, url: "https://b.test/" });
    expect(host.querySelector("textarea")).toBeNull();
    // Back on the site, the edit is still there.
    await goTo({ url: "https://a.test/other" });
    await click(button("Save"));
    expect(
      Array.from(areas.entries())
        .filter(([, s]) => s.has("cart"))
        .map(([id]) => id),
    ).toEqual(["1 a.test local"]);
  });

  it("formats JSON without changing its long numbers", async () => {
    area(1, "local").set("order", '{"id":12345678901234567890,"total":10.5}');
    await draw(Storage);
    await click(button("Edit", row("order")));
    await click(button("Format JSON"));
    await click(button("Save"));
    expect(area(1, "local").get("order")).toBe('{\n  "id": 12345678901234567890,\n  "total": 10.5\n}');
  });
});
