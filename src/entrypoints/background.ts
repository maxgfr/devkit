import { browser } from "wxt/browser";
import { actionContext, findAction, NO_CACHE_RULE_BASE } from "../lib/actions";
import { DATA_AI_PAGE, isDataAiRequest, viewerMessage } from "../lib/data-ai";
import { DATA_VIEWER_FILE, DATA_VIEWER_MESSAGE } from "../lib/data-viewer";
import { dataViewerAuto } from "../lib/data-viewer-settings";
import { loadEnvs, matchEnv, showRibbon } from "../lib/envs";
import { restoreErrorCapture } from "../lib/error-capture";
import { handleFetchText, isFetchTextRequest, verifiedPageOrigin } from "../lib/fetch-text";
import { JSON_VIEWER_SCRIPT_IDS } from "../lib/json-viewer";
import { installMockSession } from "../lib/mock-session";
import { hasPermission } from "../lib/permissions";
import { PENDING_ROUTE_KEY, type Route } from "../lib/panels";
import { registerRecorder } from "../lib/recorder";
import { registerRedirects } from "../lib/redirects-bg";
import { defaults, FORGE_KEY, type ForgeSettings } from "../lib/forge";
import { migrateRepoDepsBox } from "../lib/repo-deps-box";
import { loadPackageInfo, type PackageInfoMessage } from "../lib/repo-deps-info";
import { PASTED_TEXT_KEYS } from "../lib/utils/pasted";

const MENU = {
  page: "devkit-ask-page",
  selection: "devkit-ask-selection",
  jsonld: "devkit-jsonld",
  headers: "devkit-headers",
  element: "devkit-pick-element",
  report: "devkit-bug-report",
} as const;

function createMenus() {
  browser.contextMenus.removeAll(() => {
    browser.contextMenus.create({ id: MENU.selection, title: "Explain / review with devkit AI", contexts: ["selection"] });
    browser.contextMenus.create({ id: MENU.page, title: "Summarize this page with devkit AI", contexts: ["page"] });
    browser.contextMenus.create({ id: MENU.jsonld, title: "Inspect structured data (JSON-LD)", contexts: ["page"] });
    browser.contextMenus.create({ id: MENU.headers, title: "Inspect headers & security", contexts: ["page"] });
    browser.contextMenus.create({ id: MENU.element, title: "Pick an element for a coding agent", contexts: ["page", "link", "image"] });
    browser.contextMenus.create({ id: MENU.report, title: "Write a bug report for a coding agent", contexts: ["page"] });
  });
}

/** Opens the side panel on `route`. Must run synchronously inside the user gesture that triggered it. */
function openPanel(windowId: number, route: Route) {
  browser.sidePanel.open({ windowId }).catch(() => undefined);
  browser.storage.session.set({ [PENDING_ROUTE_KEY]: route });
}

const errorCounts = new Map<number, number>();
/** Whether a tab shows its environment's badge. Not known (no entry) once Chrome has restarted the service worker. */
const envBadges = new Map<number, boolean>();

function refreshBadge(tabId: number) {
  if (envBadges.get(tabId)) return;
  const n = errorCounts.get(tabId) ?? 0;
  browser.action.setBadgeBackgroundColor({ tabId, color: "#b91c1c" }).catch(() => undefined);
  browser.action.setBadgeText({ tabId, text: n ? (n > 99 ? "99+" : String(n)) : "" }).catch(() => undefined);
}

async function countErrors(tabId: number, url: string | undefined, count: number) {
  errorCounts.set(tabId, count);
  // The environment's badge warns about production: an error count must not cover it after a restart.
  if (!envBadges.has(tabId)) {
    const danger = Boolean(matchEnv(await loadEnvs(), url)?.env.danger);
    if (!envBadges.has(tabId)) envBadges.set(tabId, danger);
  }
  refreshBadge(tabId);
}

async function markEnv(tabId: number, url: string | undefined) {
  const match = matchEnv(await loadEnvs(), url);
  if (!match?.env.danger) {
    const shown = envBadges.get(tabId);
    envBadges.set(tabId, false);
    if (shown) refreshBadge(tabId);
    return;
  }
  envBadges.set(tabId, true);
  browser.action.setBadgeBackgroundColor({ tabId, color: match.env.color }).catch(() => undefined);
  browser.action.setBadgeText({ tabId, text: match.env.label.slice(0, 4).toUpperCase() }).catch(() => undefined);
  browser.scripting
    .executeScript({ target: { tabId }, func: showRibbon, args: [`${match.group.name} · ${match.env.label}`, match.env.color] })
    .catch(() => undefined);
}

/**
 * Earlier versions registered the data page viewer's gate at runtime, from Options. It is a static content
 * script now: drop the old registration, or data pages would ask for the viewer twice.
 */
async function unregisterLegacyDataViewer() {
  const legacy = await browser.scripting.getRegisteredContentScripts({ ids: JSON_VIEWER_SCRIPT_IDS });
  if (legacy.length) await browser.scripting.unregisterContentScripts({ ids: legacy.map((s) => s.id) });
}

/**
 * Chromium drops scripts registered at runtime when the extension updates: register the opt-ins the user turned on
 * again. Runs on every service worker start (cheap, and a no-op once registered) and when access is granted back.
 */
function restoreOptIns() {
  restoreErrorCapture().catch(() => undefined);
}

export default defineBackground(() => {
  installMockSession();
  migrateRepoDepsBox().catch(() => undefined);
  browser.runtime.onMessage.addListener((message, sender) => {
    if (!sender.tab?.id || sender.frameId !== 0) return;
    if (message?.type === "devkit:forge")
      browser.scripting.executeScript({ target: { tabId: sender.tab.id }, files: ["/forge.js"] }).catch(() => undefined);
    if (message?.type === "devkit:review-open")
      openPanel(sender.tab.windowId, {
        panel: "code-review",
        params: { file: message.file ?? "", mode: message.mode, at: String(Date.now()), tab: String(sender.tab.id) },
      });
    if (message?.type === "devkit:forge-options") browser.runtime.openOptionsPage();
  });
  restoreOptIns();
  browser.permissions.onAdded.addListener(restoreOptIns);
  browser.runtime.onInstalled.addListener(({ reason }) => {
    createMenus();
    browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => undefined);
    if (reason !== "update") return;
    unregisterLegacyDataViewer().catch(() => undefined);
    browser.storage.local.remove(PASTED_TEXT_KEYS).catch(() => undefined);
  });
  browser.runtime.onStartup.addListener(createMenus);
  registerRecorder();
  registerRedirects();

  browser.contextMenus.onClicked.addListener((info, tab) => {
    if (!tab?.windowId) return;
    if (info.menuItemId === MENU.selection)
      openPanel(tab.windowId, {
        panel: "ask",
        params: { action: "review-selection", selection: info.selectionText ?? "", at: String(Date.now()) },
      });
    else if (info.menuItemId === MENU.page)
      openPanel(tab.windowId, { panel: "ask", params: { action: "summarize", at: String(Date.now()) } });
    else if (info.menuItemId === MENU.jsonld) openPanel(tab.windowId, { panel: "jsonld" });
    else if (info.menuItemId === MENU.headers) openPanel(tab.windowId, { panel: "headers" });
    else if (info.menuItemId === MENU.element) openPanel(tab.windowId, { panel: "element", params: { pick: "1", at: String(Date.now()) } });
    else if (info.menuItemId === MENU.report) openPanel(tab.windowId, { panel: "report" });
  });

  browser.commands.onCommand.addListener(async (command, tab) => {
    if (!tab?.id) return;
    if (command === "open-side-panel") return openPanel(tab.windowId, { panel: "cache-actions" });
    const action = findAction(command);
    const ctx = actionContext(tab);
    if (!action || !ctx) return;
    const need = ctx.origin ? action.needs?.(ctx) : undefined;
    if ((action.needsPage && !ctx.origin) || (need && !(await hasPermission(need)))) {
      // Permissions can only be asked from a page: send the user to the panel where the button asks.
      return openPanel(tab.windowId, { panel: "cache-actions" });
    }
    try {
      await action.run(ctx);
    } catch {
      openPanel(tab.windowId, { panel: "cache-actions" });
    }
  });

  browser.runtime.onMessage.addListener((message: { type?: string; count?: number }, sender) => {
    if (message?.type === "devkit:errors" && sender.tab?.id !== undefined)
      countErrors(sender.tab.id, sender.tab.url, message.count ?? 0).catch(() => undefined);
  });

  // The data page viewer's gate (json-viewer.content.ts) found a data document: inject the viewer itself,
  // unless Options › Data page viewer is off.
  browser.runtime.onMessage.addListener((message: { type?: string }, sender) => {
    const tabId = sender.tab?.id;
    if (message?.type !== DATA_VIEWER_MESSAGE || tabId === undefined) return;
    dataViewerAuto()
      .then((on) => {
        if (!on) return;
        return browser.scripting.executeScript({
          target: { tabId, frameIds: [sender.frameId ?? 0] },
          files: [`/${DATA_VIEWER_FILE}` as const],
        });
      })
      .catch(() => undefined);
  });

  // The data viewer's Diff tool fetches other origins through here, without cookies. Content scripts only:
  // extension pages fetch on their own.
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (!isFetchTextRequest(message) || sender.id !== browser.runtime.id || sender.tab?.id === undefined) return;
    if (sender.url?.startsWith(browser.runtime.getURL("/"))) return;
    // The page's origin from the browser's sender: the message's own claim is only cross-checked.
    const pageOrigin = verifiedPageOrigin(message.pageOrigin, sender);
    if (message.pageOrigin !== undefined && !pageOrigin) {
      sendResponse({ ok: false, error: "devkit could not tell which page asked: reload it and try again." });
      return;
    }
    handleFetchText(message.url, pageOrigin).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  });

  // The data viewer's Ask AI drawer (data-ai.html, framed by the viewer in the tab) asks for the document, to run a
  // query or to close: relayed to the viewer's content script in the same tab, which answers only for its own drawer.
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (!isDataAiRequest(message) || sender.id !== browser.runtime.id) return;
    const tabId = sender.tab?.id;
    if (tabId === undefined || !sender.url?.startsWith(browser.runtime.getURL(DATA_AI_PAGE))) return;
    browser.tabs.sendMessage(tabId, viewerMessage(message)).then(
      (reply) => sendResponse(reply ?? { ok: false, error: "The data viewer did not answer: reload the page and open Ask AI again." }),
      () => sendResponse({ ok: false, error: "The data viewer is gone: reload the page and open Ask AI again." }),
    );
    return true;
  });

  // The Dependencies box on repository pages asks here: the registries allow any origin, and the answers are
  // cached in storage.session, which content scripts cannot read.
  browser.runtime.onMessage.addListener((message: PackageInfoMessage, _sender, sendResponse) => {
    if (message?.type !== "devkit:package-info" || !Array.isArray(message.deps)) return;
    browser.storage.local
      .get(FORGE_KEY)
      .then((s) => (((s[FORGE_KEY] as ForgeSettings | undefined)?.enrich ?? defaults.enrich) ? loadPackageInfo(message.deps) : {}))
      .then(sendResponse, () => sendResponse({}));
    return true;
  });

  browser.tabs.onUpdated.addListener((tabId, info, tab) => {
    if (info.status === "loading" && info.url) {
      errorCounts.delete(tabId);
      refreshBadge(tabId);
    }
    if (info.status === "complete") markEnv(tabId, tab.url);
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    errorCounts.delete(tabId);
    envBadges.delete(tabId);
    browser.declarativeNetRequest.updateSessionRules({ removeRuleIds: [NO_CACHE_RULE_BASE + tabId] }).catch(() => undefined);
  });
});
