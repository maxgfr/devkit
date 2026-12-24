import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { PageProvider } from "../src/ui/page";
import { Cookies, Storage } from "../src/ui/panels/cache";
import { BugReport } from "../src/ui/panels/report";
import { CacheStorageViewer, IndexedDbViewer } from "../src/ui/panels/databases";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The page the panel looks at, and what the functions run in it answer. */
const world = vi.hoisted(() => ({
  tab: { id: 1, url: "https://a.test/", title: "A", windowId: 1 },
  report: (async () => undefined) as (url: string) => Promise<unknown>,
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

vi.mock("../src/lib/bug-report-gather", async (original) => ({
  ...(await original<typeof import("../src/lib/bug-report-gather")>()),
  gatherReport: (tab: { url: string }) => world.report(tab.url),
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

describe("IndexedDB and Cache Storage", () => {
  const store = { name: "carts", keyPath: "id", autoIncrement: false, count: 1, indexes: [] };
  /** The sites whose cache entries were listed. */
  let read: string[];
  /** The last request that writes. */
  let written: unknown;
  beforeEach(() => {
    written = undefined;
    read = [];
    world.run = async (_tabId, name, [arg]) => {
      const { origin } = new URL(world.tab.url);
      if (name === "cacheOp") {
        const req = arg as { op: string };
        if (req.op === "list") return [{ name: "pages", count: 1 }];
        read.push(origin);
        return { total: 0, entries: [] };
      }
      if (name !== "idbOp") return undefined;
      const req = JSON.parse(arg as string) as { op: string };
      const record = { key: 1, primaryKey: 1, value: { id: 1, of: origin } };
      if (req.op === "list") return JSON.stringify({ supported: true, origin, databases: [{ name: "shop", version: 1, stores: [store] }] });
      if (req.op === "read") return JSON.stringify({ total: 1, records: [record] });
      if (req.op !== "get") written = req;
      return JSON.stringify(record);
    };
  });
  const openEditor = async () => {
    await draw(IndexedDbViewer);
    await click(host.querySelector<HTMLElement>(".db-node")!);
    await click(host.querySelector<HTMLElement>(".db-table button")!);
    await click(button("Edit"));
  };

  it("closes the record being edited when the tab shows another site with the same database", async () => {
    await openEditor();
    expect(host.querySelector("textarea")!.value).toContain("https://a.test");
    world.tab = { ...world.tab, url: "https://b.test/" };
    await draw(IndexedDbViewer);
    expect(host.querySelector("textarea")).toBeNull();
    await click(host.querySelector<HTMLElement>(".db-table button")!);
    expect(host.textContent).toContain("https://b.test");
  });

  it("adds the record, and never writes over another, when its key was changed", async () => {
    await openEditor();
    await click(button("Save"));
    expect(written).toMatchObject({ op: "put" });
    await click(button("Edit"));
    const area = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, '{"id": 2}');
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button("Save"));
    expect(written).toMatchObject({ op: "add", value: { id: 2 } });
  });

  it("lists the entries of the site the tab shows, not of the one before", async () => {
    await draw(CacheStorageViewer);
    await click(host.querySelector<HTMLElement>(".db-node")!);
    world.tab = { ...world.tab, url: "https://b.test/" };
    await draw(CacheStorageViewer);
    expect(read).toEqual(["https://a.test", "https://b.test"]);
  });
});

describe("BugReport", () => {
  it("does not hand over the report of the page the tab showed before", async () => {
    world.run = async () => undefined;
    let finish = () => {};
    world.report = async (url) => {
      if (url.startsWith("https://b.test")) await new Promise<void>((done) => (finish = done));
      return { url, title: `Page ${url}`, missing: {} };
    };
    await draw(BugReport);
    expect(button("Ask AI about it").disabled).toBe(false);
    world.tab = { ...world.tab, url: "https://b.test/" };
    await draw(BugReport);
    // Page B is still being read: what is known is about page A.
    expect(button("Ask AI about it").disabled).toBe(true);
    expect(button("Copy for agent").disabled).toBe(true);
    await act(async () => finish());
    await click(button("Ask AI about it"));
    const { bugReport } = await fakeBrowser.storage.session.get("bugReport");
    expect(bugReport).toMatchObject({ url: "https://b.test/", markdown: expect.stringContaining("https://b.test/") });
  });
});
