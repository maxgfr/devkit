import { DATA_VIEWER_MESSAGE, looksLikeDataPage } from "../lib/data-viewer";

/**
 * The data page viewer's gate: runs on every page, so it only checks whether the tab holds a data
 * document (JSON, XML / RSS / Atom, CSV / TSV, YAML, JSON Lines) and, if so, asks the background to
 * inject the viewer itself (/data-viewer.js). The background reads the Options toggle, so other pages
 * cost no storage read. Keep its imports small: this file is bundled into every page.
 */
export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_end",
  main() {
    if (looksLikeDataPage(document, location.href)) browser.runtime.sendMessage({ type: DATA_VIEWER_MESSAGE }).catch(() => undefined);
  },
});
