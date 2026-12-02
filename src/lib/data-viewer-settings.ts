// Options › Data page viewer: whether data documents open formatted on their own. On by default; the
// palette's "Format this data page" works either way.
import { browser } from "wxt/browser";

export const DATA_VIEWER_AUTO_KEY = "dataViewerAuto";

/** Whether the viewer formats data pages automatically (a missing value means on). */
export async function dataViewerAuto(): Promise<boolean> {
  const stored = await browser.storage.local.get(DATA_VIEWER_AUTO_KEY);
  return stored[DATA_VIEWER_AUTO_KEY] !== false;
}

export async function setDataViewerAuto(on: boolean): Promise<void> {
  await browser.storage.local.set({ [DATA_VIEWER_AUTO_KEY]: on });
}
