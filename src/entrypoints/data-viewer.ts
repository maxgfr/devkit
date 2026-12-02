import { browser } from "wxt/browser";
import { FETCH_TEXT_MESSAGE, type FetchTextResult, fetchSameOrigin } from "../lib/fetch-text";
import { mountDataViewer } from "../lib/json-viewer-view";

/**
 * Text of a URL for the viewer's Diff tool: same-origin URLs from the page, with its cookies;
 * other origins through the background (`devkit:fetch-text`), without cookies.
 */
async function fetchText(url: string): Promise<string> {
  let target: URL;
  try {
    target = new URL(url, location.href);
  } catch {
    throw new Error("Not a valid URL.");
  }
  const result: FetchTextResult | undefined =
    target.origin === location.origin
      ? await fetchSameOrigin(target.href)
      : await browser.runtime.sendMessage({ type: FETCH_TEXT_MESSAGE, url: target.href });
  if (!result) throw new Error("devkit could not fetch it: reload the extension and try again.");
  if (!result.ok) throw new Error(result.error);
  return result.text;
}

/**
 * The data page viewer (JSON, XML / RSS / Atom, CSV / TSV, YAML, JSON Lines), injected on demand:
 * by the background when the always-on gate (json-viewer.content.ts) finds a data page, and by the
 * palette's "Format this data page", which sets `__devkitJsonViewerForce` first so text/plain JSON,
 * JSON Lines and XML are formatted too. Safe to run twice.
 */
export default defineUnlistedScript(() => {
  const force = Boolean((window as { __devkitJsonViewerForce?: boolean }).__devkitJsonViewerForce);
  return mountDataViewer(document, { force, url: location.href, services: { fetchText } });
});
