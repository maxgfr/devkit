import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { gatherContext } from "../src/lib/ai/gather";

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
