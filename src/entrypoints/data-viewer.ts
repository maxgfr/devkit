import { browser } from "wxt/browser";
import { type ApplyReply, type CloseReply, type ContextReply, capSnapshot, DATA_AI_PAGE, isDataAiViewerMessage } from "../lib/data-ai";
import { FETCH_TEXT_MESSAGE, type FetchTextResult, fetchSameOrigin } from "../lib/fetch-text";
import { mountDataViewer, type ViewerApi } from "../lib/json-viewer-view";
import { parseQuery } from "../lib/viewer/query";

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
 * The Ask AI drawer's requests, relayed by the background: answered only by the viewer whose open
 * drawer holds the request's nonce, so a page that frames data-ai.html itself gets nothing.
 */
function listenToDrawer(api: ViewerApi) {
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (sender.id !== browser.runtime.id || !isDataAiViewerMessage(message)) return;
    const nonce = api.aiNonce();
    if (!nonce || message.nonce !== nonce) return;
    if (message.op === "context") {
      const { url, format, contentType, text, value } = api.snapshot();
      sendResponse({ ok: true, snapshot: capSnapshot({ url, format, contentType, text, value }) } satisfies ContextReply);
    } else if (message.op === "apply") {
      const query = message.query ?? "";
      const parsed = parseQuery(query);
      if (!parsed.ok) sendResponse({ ok: false, error: `${parsed.error} (at character ${parsed.at + 1})` } satisfies ApplyReply);
      else {
        const result = api.applyQuery(query);
        sendResponse(
          (result.ok
            ? { ok: true, count: result.count ?? 0 }
            : { ok: false, error: result.error ?? "The query failed." }) satisfies ApplyReply,
        );
      }
    } else {
      api.closeAi();
      sendResponse({ ok: true } satisfies CloseReply);
    }
  });
}

/**
 * The data page viewer (JSON, XML / RSS / Atom, CSV / TSV, YAML, JSON Lines), injected on demand:
 * by the background when the always-on gate (json-viewer.content.ts) finds a data page, and by the
 * palette's "Format this data page", which sets `__devkitJsonViewerForce` first so text/plain JSON,
 * JSON Lines and XML are formatted too. Safe to run twice.
 */
export default defineUnlistedScript(() => {
  const force = Boolean((window as { __devkitJsonViewerForce?: boolean }).__devkitJsonViewerForce);
  return mountDataViewer(document, {
    force,
    url: location.href,
    services: { fetchText, aiFrameUrl: browser.runtime.getURL(DATA_AI_PAGE), onApi: listenToDrawer },
  });
});
