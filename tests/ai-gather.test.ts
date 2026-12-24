import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { gatherContext } from "../src/lib/ai/gather";
import { REPORT_HANDOFF_KEY } from "../src/lib/bug-report";
import { ELEMENT_HANDOFF_KEY } from "../src/lib/element";

const PIXEL = "data:image/jpeg;base64,AAAA";

let capture: ReturnType<typeof vi.fn>;
/** The tab shown in the window. */
let shown: number;

beforeEach(() => {
  fakeBrowser.reset();
  shown = 1;
  capture = vi.fn(async () => PIXEL);
  Object.assign(fakeBrowser.tabs, { captureVisibleTab: capture, query: vi.fn(async () => [{ id: shown }]) });
});

const tab = { id: 1, url: "https://app.test/a?x=1#top", title: "A", windowId: 7 };

describe("gatherContext: screenshot", () => {
  it("captures the tab when it is the one shown in its window", async () => {
    const ctx = await gatherContext(tab, ["screenshot"]);
    expect(ctx.screenshot).toBe(PIXEL);
    expect(capture).toHaveBeenCalledWith(7, { format: "jpeg", quality: 75 });
  });

  it("does not capture another tab in its place", async () => {
    shown = 2;
    const ctx = await gatherContext(tab, ["screenshot"]);
    expect(capture).not.toHaveBeenCalled();
    expect(ctx.screenshot).toBeUndefined();
    expect(ctx.screenshotMissing).toMatch(/not the visible one/);
  });
});

describe("gatherContext: picked element and bug report", () => {
  const store = (url: string) =>
    fakeBrowser.storage.session.set({
      [ELEMENT_HANDOFF_KEY]: { tabId: 1, url, markdown: "the element", image: PIXEL, at: 1 },
      [REPORT_HANDOFF_KEY]: { tabId: 1, url, markdown: "the report", image: PIXEL, at: 1 },
    });

  it("gives the ones of this page", async () => {
    await store("https://app.test/a?x=1");
    const ctx = await gatherContext(tab, ["element", "report"]);
    expect(ctx).toMatchObject({ element: "the element", elementImage: PIXEL, report: "the report", reportImage: PIXEL });
  });

  it("leaves out the ones of the page the tab showed before", async () => {
    await store("https://bank.test/account");
    const ctx = await gatherContext(tab, ["element", "report"]);
    expect(ctx).toEqual({ url: tab.url, title: "A" });
  });
});
