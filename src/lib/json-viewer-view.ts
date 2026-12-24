// The data page viewer (JSON, XML / RSS / Atom, CSV / TSV, YAML, JSON Lines): vanilla DOM in a
// shadow root, so it stays light and the page's styles cannot reach it. Mounted by
// src/entrypoints/data-viewer.ts; tested in happy-dom.
import { CHROME_XML_SOURCE_ID, type DataFormat, detectFormat, FORMAT_LABELS, formatFromContentType, formatFromUrl } from "./data-viewer";
import { type CsvTable, csvTable } from "./formats/csv";
import { invalidLinesMessage, parseJsonLines } from "./formats/jsonl";
import {
  type DomLike,
  findParserError,
  hasXmlStylesheet,
  invalidXmlMessage,
  looksLikeXml,
  parserErrorMessage,
  parseXml,
  serializeXml,
  type XmlParseResult,
  xmlErrorPosition,
} from "./formats/xml";
import { parseYaml, yamlProblemMessage } from "./formats/yaml";
import { childPath, downloadName, formatSize, invalidMessage, JSON_VIEWER_HOST_ID, MAX_FORMAT_CHARS, rawJsonPre } from "./json-viewer";
import { parseJson } from "./utils/json";
import { hasWritten, jsonText } from "./utils/json-exact";
import { type Body, elementFactory, type ViewCtx, XHTML } from "./viewer/ctx";
import { createCsvTable, createRecordTable } from "./viewer/csv-table";
import { CSS } from "./viewer/css";
import { createJsonTree } from "./viewer/json-tree";
import { parseQuery, type QueryHit, runQueryReport } from "./viewer/query";
import { type Records, recordsOf } from "./viewer/records";
import { createDiffPanel, createTypesPanel, type Panel } from "./viewer/tools";
import { createXmlTree } from "./viewer/xml-tree";

export type MountStatus = "tree" | "raw" | "invalid" | "unsupported" | "large" | "already" | "not-data";

export interface MountOptions {
  /** Explicit request (palette action): also format `text/plain` documents that sniff as JSON, JSON Lines or XML. */
  force?: boolean;
  /** Defaults to `document.contentType`. */
  contentType?: string;
  /** Defaults to `location.href`; names the downloaded file and hints the format by its extension. */
  url?: string;
  /** What the extension around the viewer offers it. */
  services?: ViewerServices;
  /**
   * Tests only (happy-dom dispatches untrusted events): let scripted clicks and key presses use the
   * controls that start network or model work (Diff's Fetch, Ask AI). Never set in the extension:
   * the shadow root is open, so the page could otherwise script them.
   */
  allowUntrustedEvents?: boolean;
}

export interface ViewerServices {
  /** Fetches a URL's text (the Diff tool's "Fetch"); without it, comparing with a URL is off. */
  fetchText?(url: string): Promise<string>;
  /** The AI drawer's page: the Ask AI button shows only when it is set. */
  aiFrameUrl?: string;
  /** The AI drawer was opened (Ask AI). */
  onAskAi?(): void;
  /** Called once the viewer is mounted, with what other parts of devkit can do with it. */
  onApi?(api: ViewerApi): void;
}

export interface ViewerSnapshot {
  url: string;
  /** A `DataFormat`: json, yaml, jsonl, xml, csv or tsv. */
  format: string;
  contentType: string;
  /** The document's text, as served. */
  text: string;
  /** The parsed value (JSON, YAML, the valid lines of JSON Lines), when there is one. */
  value?: unknown;
}

export interface ViewerApi {
  snapshot(): ViewerSnapshot;
  /** Runs a query (JSONPath or jq-lite) and shows its results, as if typed in the Query bar. */
  applyQuery(q: string): { ok: boolean; error?: string; count?: number; truncated?: true };
  /** The open AI drawer's nonce (the `#n=` of its page's URL), or null when the drawer is closed. */
  aiNonce(): string | null;
  /** Closes the AI drawer (its page goes away, which stops any answer being streamed). */
  closeAi(): void;
}

/** Runs the drawer's query in the viewer: whatever goes wrong comes back as an error, never as a throw. */
export function applyFromDrawer(
  api: Pick<ViewerApi, "applyQuery">,
  query: string,
): { ok: true; count: number; truncated?: true } | { ok: false; error: string } {
  try {
    const parsed = parseQuery(query);
    if (!parsed.ok) return { ok: false, error: `${parsed.error} (at character ${parsed.at + 1})` };
    const result = api.applyQuery(query);
    if (!result.ok) return { ok: false, error: result.error ?? "The query failed." };
    // truncated: the query was too expensive and stopped early, so the count is a lower bound.
    return result.truncated ? { ok: true, count: result.count ?? 0, truncated: true } : { ok: true, count: result.count ?? 0 };
  } catch (e) {
    return { ok: false, error: `The query could not run: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Width of the AI drawer, in CSS pixels: default, and bounds when resized. */
export const AI_DRAWER_WIDTH = { initial: 400, min: 300, max: 900 };

/** 128 random bits, hex: the AI drawer's page proves with it that this viewer opened it. */
function drawerNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Results shown at most for one query. */
export const MAX_QUERY_RESULTS = 10_000;

const PAGE_STYLE_ID = `${JSON_VIEWER_HOST_ID}-style`;

/** The document's text, as the page holds it. */
interface PageSource {
  text: string;
  /** An XML document (Chrome's XML viewer or a raw XML DOM). */
  xml?: boolean;
  /** The browser already failed to parse the XML document. */
  xmlError?: XmlParseResult;
}

const serialize = (nodes: ArrayLike<Node>) => {
  const s = new XMLSerializer();
  return Array.from(nodes, (n) => s.serializeToString(n)).join("\n");
};

/**
 * The text of a data document, or null when the page is not one: the single `<pre>` Chrome shows
 * text and JSON in, or the source of an XML document (moved aside by Chrome's XML viewer, or the
 * document itself). XML documents styled with `<?xml-stylesheet?>` are left alone.
 */
export function readPageSource(doc: Document, contentType: string): PageSource | null {
  const chromeSource = doc.getElementById(CHROME_XML_SOURCE_ID);
  if (chromeSource) {
    const nodes = chromeSource.childNodes as unknown as ArrayLike<DomLike>;
    if (hasXmlStylesheet(nodes)) return null;
    return { text: serialize(chromeSource.childNodes), xml: true };
  }
  const root = doc.documentElement;
  if (root && root.namespaceURI !== XHTML && formatFromContentType(contentType) === "xml") {
    if (hasXmlStylesheet(doc.childNodes as unknown as ArrayLike<DomLike>)) return null;
    const error = findParserError(doc);
    if (!error) return { text: serialize(doc.childNodes), xml: true };
    // Chrome keeps the document up to the first error, with a <parsererror> inside.
    const message = parserErrorMessage(error);
    const clone = root.cloneNode(true) as Element;
    for (const e of Array.from(clone.getElementsByTagName("parsererror"))) e.remove();
    return {
      text: error === root ? "" : serialize([clone]),
      xml: true,
      xmlError: { ok: false, error: message, ...(xmlErrorPosition(message) ?? {}) },
    };
  }
  const pre = rawJsonPre(doc.body);
  return pre ? { text: pre.textContent ?? "" } : null;
}

/** What the viewer shows for one format: built from the text, before any DOM. */
interface FormatModel {
  format: DataFormat;
  /** The parsed view is available. */
  ok: boolean;
  /** Why it is not. */
  failure?: "invalid" | "unsupported";
  banner?: { tone: "error" | "info"; title: string; detail?: string };
  parsedLabel: string;
  parsedTitle: string;
  filterLabel: string;
  tree: boolean;
  copy: { title: string; done: string; text: () => string };
  download: { name: string; type: string; text: () => string };
  meta?: string;
  /** The parsed value, for the tools (query, table, types, diff): JSON, YAML and JSON Lines. */
  value?: unknown;
  tools?: boolean;
  body(ctx: ViewCtx): Body & { controls?: HTMLElement[] };
}

const pretty = (value: unknown, written?: string) => jsonText(value, 2, written) ?? "null";

const ROUNDED = {
  tone: "info" as const,
  title: "Numbers too long for JavaScript",
  detail: " are shown and copied as written. Queries, types and the diff read them rounded.",
};

/** A query result's label: its path, or where a computed one (a slice, map, length…) comes from. */
const hitLabel = (hit: QueryHit) => (hit.computed ? `computed from ${hit.path}` : hit.path);

function buildModel(format: DataFormat, source: PageSource, url: string): FormatModel {
  const text = source.text;
  const tree = { parsedLabel: "Parsed", parsedTitle: "Collapsible tree", filterLabel: "Filter keys and values", tree: true };
  const raw = { title: "Copy the raw text", done: "Copied the raw text.", text: () => text };
  if (format === "json") {
    const parsed = parseJson(text);
    return {
      format,
      ...tree,
      ok: parsed.ok,
      ...(parsed.ok
        ? parsed.written !== undefined || hasWritten(parsed.value)
          ? { banner: ROUNDED }
          : {}
        : {
            failure: "invalid" as const,
            banner: {
              tone: "error" as const,
              title: invalidMessage(parsed),
              detail: parsed.line && parsed.error ? ` (${parsed.error})` : "",
            },
          }),
      copy: parsed.ok
        ? { title: "Copy the JSON, indented", done: "Copied the JSON, indented.", text: () => pretty(parsed.value, parsed.written) }
        : raw,
      download: {
        name: downloadName(url),
        type: "application/json",
        text: () => (parsed.ok ? pretty(parsed.value, parsed.written) : text),
      },
      value: parsed.value,
      tools: parsed.ok,
      body: (ctx) => createJsonTree(ctx, parsed.value, undefined, parsed.written),
    };
  }
  if (format === "yaml") {
    const parsed = parseYaml(text);
    const docs = parsed.documents ?? 0;
    const asJson = { title: "Copy as JSON, indented", done: "Copied as JSON, indented.", text: () => pretty(parsed.value) };
    return {
      format,
      ...tree,
      ok: parsed.ok,
      ...(parsed.ok
        ? {}
        : {
            failure: parsed.unsupported ? ("unsupported" as const) : ("invalid" as const),
            banner: { tone: parsed.unsupported ? ("info" as const) : ("error" as const), title: yamlProblemMessage(parsed) },
          }),
      meta: docs > 1 ? `${docs} documents` : undefined,
      copy: parsed.ok ? asJson : raw,
      download: parsed.ok
        ? { name: downloadName(url, "json"), type: "application/json", text: () => pretty(parsed.value) }
        : { name: downloadName(url, "yaml"), type: "text/yaml", text: () => text },
      value: parsed.value,
      tools: parsed.ok,
      body: (ctx) =>
        createJsonTree(ctx, parsed.value, docs > 1 ? { labels: Array.from({ length: docs }, (_, i) => `document ${i + 1}`) } : undefined),
    };
  }
  if (format === "jsonl") {
    const parsed = parseJsonLines(text);
    const values = parsed.items.map((l) => (l.ok ? l.value : undefined));
    const ok = parsed.valid > 0;
    const first = parsed.items.find((l) => !l.ok);
    return {
      format,
      ...tree,
      ok,
      ...(ok ? {} : { failure: "invalid" as const }),
      ...(parsed.invalid
        ? {
            banner: {
              tone: "error" as const,
              title: invalidLinesMessage(parsed),
              detail: first ? ` (line ${first.line}: ${first.error})` : "",
            },
          }
        : {}),
      meta: `${parsed.items.length.toLocaleString("en-US")} line${parsed.items.length === 1 ? "" : "s"}`,
      copy: ok
        ? {
            title: "Copy the valid lines as a JSON array",
            done: "Copied as a JSON array.",
            text: () => pretty(values.filter((v) => v !== undefined)),
          }
        : raw,
      download: {
        name: downloadName(url, "json"),
        type: "application/json",
        text: () => (ok ? pretty(values.filter((v) => v !== undefined)) : text),
      },
      value: values.filter((v) => v !== undefined),
      tools: ok,
      body: (ctx) =>
        createJsonTree(ctx, values, {
          labels: parsed.items.map((l) => `line ${l.line}`),
          errors: parsed.items.map((l) => (l.ok ? undefined : l.error)),
          texts: parsed.items.map((l) => l.text),
        }),
    };
  }
  if (format === "xml") {
    const parsed = source.xmlError ?? parseXml(text, new DOMParser());
    const doc = parsed.doc;
    return {
      format,
      ok: parsed.ok,
      parsedLabel: "Tree",
      parsedTitle: "Collapsible element tree",
      filterLabel: "Filter tags, attributes and text",
      tree: true,
      ...(parsed.ok
        ? {}
        : {
            failure: "invalid" as const,
            banner: {
              tone: "error" as const,
              title: invalidXmlMessage(parsed),
              detail: source.xmlError && text ? " (the raw view shows the document up to that point)" : "",
            },
          }),
      copy: doc ? { title: "Copy the XML, indented", done: "Copied the XML, indented.", text: () => serializeXml(doc) } : raw,
      download: { name: downloadName(url, "xml"), type: "application/xml", text: () => (doc ? serializeXml(doc) : text) },
      body: (ctx) => createXmlTree(ctx, doc!),
    };
  }
  // CSV and TSV.
  const table = csvTable(text, { preferTab: format === "tsv" });
  let body: ReturnType<typeof createCsvTable> | null = null;
  return {
    format,
    ok: true,
    ...(csvProblem(table) ? { banner: csvProblem(table)! } : {}),
    parsedLabel: "Table",
    parsedTitle: "Table with sortable columns",
    filterLabel: "Filter rows",
    tree: false,
    copy: { title: `Copy the ${FORMAT_LABELS[format]} as served`, done: `Copied the ${FORMAT_LABELS[format]}.`, text: () => text },
    download: { name: downloadName(url, format), type: format === "tsv" ? "text/tab-separated-values" : "text/csv", text: () => text },
    body: (ctx) => {
      body ??= createCsvTable(ctx, text, { table });
      return body;
    },
  };
}

/** A banner for a CSV that does not split cleanly: an unterminated quote, or rows with a different number of fields. */
function csvProblem(table: CsvTable): FormatModel["banner"] | null {
  const issue = table.issues[0];
  if (issue)
    return { tone: "error", title: `${issue.message} at line ${issue.line}`, detail: " (the rest of the file is read as that one field)" };
  if (!table.ragged.length) return null;
  const n = table.ragged.length;
  const lines = table.ragged.slice(0, 10).join(", ") + (n > 10 ? "…" : "");
  return {
    tone: "info",
    title: `${n.toLocaleString("en-US")} row${n === 1 ? " has" : "s have"} a different number of fields`,
    detail: ` (line${n === 1 ? "" : "s"} ${lines})`,
  };
}

/** For a large document the viewer does not parse up front: whether it is worth showing at all. */
function plausible(format: DataFormat, text: string): boolean {
  if (format === "json") return /^\s*[[{]/.test(text);
  if (format === "xml") return looksLikeXml(text);
  return true;
}

/**
 * Replaces the browser's view of a data document with the viewer. Does nothing (and says why) when
 * the page is not a data document or already has the viewer, so injecting it twice is safe.
 */
export function mountDataViewer(doc: Document = document, opts: MountOptions = {}): MountStatus {
  if (doc.getElementById(JSON_VIEWER_HOST_ID)) return "already";
  const contentType = opts.contentType ?? doc.contentType ?? "";
  const url = opts.url ?? doc.location?.href ?? "";
  const source = readPageSource(doc, contentType);
  if (!source || (!source.text.trim() && !source.xmlError)) return "not-data";
  const detection = source.xml
    ? { format: "xml" as const, declared: true }
    : detectFormat({ contentType, url, text: source.text, force: opts.force });
  if (!detection) return "not-data";
  const { format } = detection;
  const large = source.text.length > MAX_FORMAT_CHARS;
  const model = large ? null : buildModel(format, source, url);
  if (!detection.declared) {
    // Plain text is formatted only when it reads as the format, unless the user asked for a file whose extension names it.
    const explicit = opts.force && formatFromUrl(url) === format;
    if (large ? !plausible(format, source.text) : !model!.ok && !explicit) return "not-data";
  }

  const host = takeOver(doc);
  const root = host.attachShadow({ mode: "open" });
  host.dataset.format = format;
  const api = createViewer(doc, root, host, {
    text: source.text,
    format,
    url,
    contentType,
    model,
    services: opts.services ?? {},
    allowUntrustedEvents: opts.allowUntrustedEvents === true,
    build: () => buildModel(format, source, url),
  });
  opts.services?.onApi?.(api);
  return host.dataset.state as MountStatus;
}

/** Hides the page (kept in the DOM, untouched) and adds the viewer's host. XML documents get an XHTML body first. */
function takeOver(doc: Document): HTMLElement {
  const { el } = elementFactory(doc);
  let body = doc.body as HTMLElement | null;
  if (!body) {
    // An XML document shown as is (no XML viewer): move it into a hidden holder of a new XHTML root.
    const html = doc.createElementNS(XHTML, "html");
    html.append(el("head"));
    body = el("body");
    html.append(body);
    const holder = el("div");
    holder.id = `${JSON_VIEWER_HOST_ID}-source`;
    const old = doc.documentElement;
    if (old) doc.replaceChild(html, old);
    else doc.append(html);
    if (old) holder.append(old);
    body.append(holder);
  }
  const style = el("style");
  style.id = PAGE_STYLE_ID;
  // Hides the raw <pre> or XML source and Chrome's own controls (its "Pretty-print" box, its XML tree).
  style.textContent = `:root{color-scheme:light dark}html,body{margin:0!important;padding:0!important}body>:not(#${JSON_VIEWER_HOST_ID}){display:none!important}`;
  (doc.head ?? doc.documentElement).append(style);
  const host = el("div");
  host.id = JSON_VIEWER_HOST_ID;
  body.append(host);
  return host;
}

interface ViewerInput {
  text: string;
  format: DataFormat;
  url: string;
  contentType: string;
  /** Null when the document was too large to parse up front. */
  model: FormatModel | null;
  services: ViewerServices;
  /** See `MountOptions.allowUntrustedEvents`. */
  allowUntrustedEvents: boolean;
  build: () => FormatModel;
}

type Mode = "parsed" | "raw" | "table";
type ActiveBody = Body & { controls?: HTMLElement[] };

const QUERY_PLACEHOLDER = "$.items[?@.price > 10].name  or  .items[] | select(.ok)";

function createViewer(doc: Document, shadow: ShadowRoot, host: HTMLElement, input: ViewerInput): ViewerApi {
  const { text, format, services } = input;
  /**
   * The shadow root is open, so the page can script the viewer's controls: those that start network
   * or model work act only on the user's own clicks and key presses (`isTrusted`).
   */
  const trusted = (event: Event) => event.isTrusted || input.allowUntrustedEvents;
  let model = input.model;
  const label = FORMAT_LABELS[format];
  const { el, button } = elementFactory(doc);
  let mode: Mode = model?.ok ? "parsed" : "raw";
  let body: ActiveBody | null = null;

  const style = el("style", undefined, CSS);
  const app = el("div", "app");
  const top = el("div", "top");
  const bar = el("div", "bar");
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", `${label} viewer`);
  const brand = el("span", "brand", "devkit");
  brand.title = "Formatted by devkit. Turn it off in devkit's options.";
  const seg = el("div", "seg");
  const parsedBtn = button("Parsed");
  const rawBtn = button("Raw", undefined, "The document as the server sent it");
  const tableBtn = button("Table", undefined, "The items as a table with sortable columns");
  seg.append(parsedBtn, rawBtn);
  const expandBtn = button("Expand all", undefined, "Alt-click a toggle to expand one branch");
  const collapseBtn = button("Collapse all");
  const search = el("input");
  search.type = "search";
  const matches = el("span", "meta");
  matches.setAttribute("aria-live", "polite");
  const controls = el("span", "controls");
  const meta = el("span", "meta");
  const wrapBtn = button("Wrap", undefined, format === "csv" || format === "tsv" ? "Wrap long cells" : "Wrap long lines");
  wrapBtn.setAttribute("aria-pressed", "false");
  const copyBtn = button("Copy");
  const downloadBtn = button("Download");
  const size = el("span", "meta", formatSize(text.length));

  // Tools: query, types and diff for documents parsed to a value; Ask AI when the extension offers it.
  const tools = el("span", "tools");
  tools.setAttribute("role", "group");
  tools.setAttribute("aria-label", "Tools");
  const queryBtn = button("Query", undefined, "Query the document with JSONPath ($…) or jq (.…)");
  const typesBtn = button("Types", undefined, "TypeScript, Zod and JSON Schema inferred from the data");
  const diffBtn = button("Diff", undefined, "Compare with pasted JSON or another URL");
  for (const b of [queryBtn, typesBtn, diffBtn]) b.setAttribute("aria-pressed", "false");
  tools.append(queryBtn, typesBtn, diffBtn);
  const askBtn = services.aiFrameUrl ? button("Ask AI", "ask", "Ask your AI model about this document") : null;
  if (askBtn) tools.append(askBtn);
  bar.append(
    brand,
    seg,
    expandBtn,
    collapseBtn,
    search,
    matches,
    controls,
    el("span", "grow"),
    meta,
    size,
    wrapBtn,
    copyBtn,
    downloadBtn,
    tools,
  );

  // The query bar, under the toolbar.
  const queryBar = el("div", "querybar");
  queryBar.id = "devkit-query";
  queryBar.setAttribute("role", "search");
  queryBar.setAttribute("aria-label", "Query");
  queryBar.hidden = true;
  queryBtn.setAttribute("aria-controls", queryBar.id);
  const queryInput = el("input", "query");
  queryInput.type = "text";
  queryInput.spellcheck = false;
  queryInput.autocomplete = "off";
  queryInput.placeholder = QUERY_PLACEHOLDER;
  queryInput.setAttribute("aria-label", "Query (JSONPath or jq)");
  const runBtn = button("Run", "primary", "Run the query (Enter)");
  const queryStatus = el("span", "meta");
  queryStatus.setAttribute("aria-live", "polite");
  const backBtn = button("Back to document");
  const copyResultsBtn = button("Copy results", undefined, "Copy the results as a JSON array");
  backBtn.hidden = copyResultsBtn.hidden = true;
  const queryError = el("div", "qerror");
  queryError.setAttribute("role", "alert");
  queryError.hidden = true;
  queryBar.append(queryInput, runBtn, queryStatus, el("span", "grow"), copyResultsBtn, backBtn, queryError);
  top.append(bar, queryBar);

  const banner = el("div", "banner");
  banner.setAttribute("role", "status");
  banner.hidden = true;
  const panelArea = el("div", "panels");
  panelArea.id = "devkit-tool-panel";
  panelArea.hidden = true;
  typesBtn.setAttribute("aria-controls", panelArea.id);
  diffBtn.setAttribute("aria-controls", panelArea.id);
  const view = el("main", "view");
  const toastEl = el("div", "toast");
  toastEl.setAttribute("role", "status");
  toastEl.setAttribute("aria-live", "polite");
  app.append(top, banner, panelArea, view, toastEl);
  shadow.append(style, app);

  /* The Ask AI drawer: an extension page in an iframe, on the right; the document stays usable beside it. */
  let ai: { nonce: string; drawer: HTMLElement } | null = null;
  let aiWidth = AI_DRAWER_WIDTH.initial;
  const setAiWidth = (w: number) => {
    const max = Math.max(AI_DRAWER_WIDTH.min, Math.min(AI_DRAWER_WIDTH.max, (doc.defaultView?.innerWidth ?? 1200) - 240));
    aiWidth = Math.round(Math.max(AI_DRAWER_WIDTH.min, Math.min(max, w)));
    app.style.setProperty("--ai-w", `${aiWidth}px`);
    if (ai) ai.drawer.querySelector('[role="separator"]')?.setAttribute("aria-valuenow", String(aiWidth));
  };
  const closeAi = () => {
    if (!ai) return;
    ai.drawer.remove();
    ai = null;
    app.classList.remove("ai-open");
    askBtn?.setAttribute("aria-pressed", "false");
    askBtn?.setAttribute("aria-expanded", "false");
    askBtn?.focus();
  };
  const openAi = () => {
    if (ai || !services.aiFrameUrl) return;
    const nonce = drawerNonce();
    const drawer = el("aside", "ai-drawer");
    drawer.id = "devkit-ai-drawer";
    drawer.setAttribute("aria-label", "Ask AI");
    const head = el("div", "ai-head");
    const closeBtn = button("Close", undefined, "Close the AI drawer (Escape)");
    closeBtn.setAttribute("aria-label", "Close the AI drawer");
    closeBtn.addEventListener("click", closeAi);
    head.append(
      el("strong", undefined, "Ask AI"),
      el("span", "meta", "about this document, with your model"),
      el("span", "grow"),
      closeBtn,
    );
    // Drag the left edge (or use the arrow keys on it) to resize.
    const handle = el("div", "ai-resize");
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    handle.setAttribute("aria-label", "Resize the AI drawer");
    handle.setAttribute("aria-valuemin", String(AI_DRAWER_WIDTH.min));
    handle.setAttribute("aria-valuemax", String(AI_DRAWER_WIDTH.max));
    handle.setAttribute("aria-valuenow", String(aiWidth));
    handle.tabIndex = 0;
    handle.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      setAiWidth(aiWidth + (event.key === "ArrowLeft" ? 40 : -40));
    });
    handle.addEventListener("pointerdown", (event) => {
      event.preventDefault();
      handle.setPointerCapture?.(event.pointerId);
      drawer.classList.add("resizing");
      const startX = event.clientX;
      const startW = aiWidth;
      const move = (e: PointerEvent) => setAiWidth(startW + (startX - e.clientX));
      const up = () => {
        drawer.classList.remove("resizing");
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    });
    const frame = el("iframe", "ai-frame");
    frame.title = "devkit Ask AI";
    frame.setAttribute("allow", "clipboard-write");
    frame.src = `${services.aiFrameUrl}#n=${nonce}`;
    drawer.append(handle, head, frame);
    app.append(drawer);
    ai = { nonce, drawer };
    setAiWidth(aiWidth);
    app.classList.add("ai-open");
    askBtn?.setAttribute("aria-pressed", "true");
    askBtn?.setAttribute("aria-expanded", "true");
    frame.addEventListener("load", () => frame.focus(), { once: true });
    services.onAskAi?.();
  };
  if (askBtn) {
    askBtn.setAttribute("aria-pressed", "false");
    askBtn.setAttribute("aria-expanded", "false");
    askBtn.setAttribute("aria-controls", "devkit-ai-drawer");
    askBtn.addEventListener("click", (event) => {
      if (ai) closeAi();
      else if (trusted(event)) openAi();
    });
    // Escape closes the drawer, unless a field of the viewer uses it (clearing the filter or the query).
    doc.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !ai || event.defaultPrevented) return;
      const target = event.composedPath()[0] as HTMLElement | undefined;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA") && (target as HTMLInputElement).value) return;
      closeAi();
    });
  }

  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const toast = (message: string) => {
    toastEl.textContent = message;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 1800);
  };

  const copy = async (value: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch {
      // No clipboard API (plain http pages are not secure contexts): fall back to a selection.
      const area = el("textarea");
      area.value = value;
      area.setAttribute("readonly", "");
      area.className = "offscreen";
      app.append(area);
      area.select();
      let ok = false;
      try {
        ok = doc.execCommand("copy");
      } catch {
        ok = false;
      }
      area.remove();
      return ok;
    }
  };

  const ctx: ViewCtx = { doc, app, view, el, button, toast, copy };

  /* What the tools work on: the document's value, or the results of a query. */

  let results: { hits: QueryHit[]; body: Body } | null = null;
  let records: Records | null = null;
  let tableBody: ActiveBody | null = null;
  /** The filter each body last applied, and its count. */
  const applied = new WeakMap<Body, { query: string; count: number | null }>();
  const hasTools = () => Boolean(model?.ok && model.tools);
  const currentValue = (): unknown => (results ? results.hits.map((h) => h.value) : model?.value);

  /** The value changed (a query ran or was cleared, or the document was formatted): records, table and panels follow. */
  const valueChanged = () => {
    records = hasTools() ? recordsOf(currentValue()) : null;
    tableBody = null;
    if (records) seg.append(tableBtn);
    else {
      tableBtn.remove();
      if (mode === "table") mode = "parsed";
    }
    openPanel?.panel.refresh();
  };

  const activeBody = (): ActiveBody | null => {
    if (mode === "raw") return null;
    if (mode === "table") {
      if (!tableBody && records) {
        const hits = results?.hits;
        const n = records.rows.length;
        const total = (currentValue() as unknown[]).length;
        tableBody = createRecordTable(ctx, records, {
          sizeLabel: `${n.toLocaleString("en-US")} row${n === 1 ? "" : "s"} × ${records.columns.length.toLocaleString("en-US")} column${records.columns.length === 1 ? "" : "s"}${n < total ? ` (first ${n.toLocaleString("en-US")} of ${total.toLocaleString("en-US")})` : ""}${hits ? ", query results" : ""}`,
          rowTitle: (i) => {
            const hit = hits?.[i];
            return hit ? hitLabel(hit) : childPath("$", i);
          },
        });
      }
      return tableBody;
    }
    return results?.body ?? body;
  };

  /** Applies the model to the toolbar (again after "Format anyway"). */
  const setup = () => {
    parsedBtn.textContent = model?.parsedLabel ?? "Parsed";
    parsedBtn.title = model?.parsedTitle ?? "Collapsible tree";
    expandBtn.hidden = collapseBtn.hidden = model ? !model.tree : false;
    meta.textContent = model?.meta ?? "";
    copyBtn.title = model?.copy.title ?? "Copy the raw text";
    downloadBtn.title = `Save as ${model?.download.name ?? downloadName(input.url, format)}`;
    body = model?.ok ? model.body(ctx) : null;
    for (const b of [queryBtn, typesBtn, diffBtn]) b.hidden = !hasTools();
    tools.hidden = !Array.from(tools.children).some((c) => !(c as HTMLElement).hidden);
    valueChanged();
  };

  const filterLabel = () => (mode === "table" ? "Filter rows" : (model?.filterLabel ?? "Filter keys and values"));

  const renderRaw = () => {
    view.replaceChildren(el("pre", "raw", text));
  };

  const countText = (b: Body, count: number | null) =>
    count === null ? "" : b.countLabel ? b.countLabel(count) : `${count.toLocaleString("en-US")} match${count === 1 ? "" : "es"}`;

  /** Filters `b` with the search box, which renders it. */
  const filterBody = (b: Body) => {
    const count = b.filter(search.value);
    applied.set(b, { query: search.value, count });
    matches.textContent = countText(b, count);
  };

  const render = () => {
    host.dataset.state = mode !== "raw" ? "tree" : !model ? "large" : model.ok ? "raw" : (model.failure ?? "invalid");
    parsedBtn.setAttribute("aria-pressed", String(mode === "parsed"));
    rawBtn.setAttribute("aria-pressed", String(mode === "raw"));
    tableBtn.setAttribute("aria-pressed", String(mode === "table"));
    parsedBtn.disabled = !body;
    for (const b of [expandBtn, collapseBtn]) b.disabled = mode !== "parsed";
    search.disabled = mode === "raw";
    const label = filterLabel();
    search.placeholder = label;
    search.setAttribute("aria-label", label);
    const active = activeBody();
    controls.replaceChildren(...(active?.controls ?? []));
    for (const c of Array.from(controls.querySelectorAll("button"))) c.disabled = mode === "raw";
    if (active) {
      app.style.setProperty("--bar-h", `${top.offsetHeight || 48}px`);
      const last = applied.get(active);
      if ((last?.query ?? "") !== search.value) filterBody(active);
      else {
        active.render();
        matches.textContent = countText(active, last?.count ?? null);
      }
    } else renderRaw();
  };

  const showBanner = () => {
    banner.replaceChildren();
    banner.className = "banner";
    banner.hidden = true;
    banner.setAttribute("role", "status");
    if (!model) {
      banner.classList.add("info");
      banner.hidden = false;
      const formatBtn = button("Format anyway");
      formatBtn.addEventListener("click", () => {
        model = input.build();
        mode = model.ok ? "parsed" : "raw";
        setup();
        showBanner();
        render();
      });
      banner.append(
        el("span", "grow", `This document is ${formatSize(text.length)}: shown as raw text so the tab stays responsive.`),
        formatBtn,
      );
    } else if (model.banner) {
      banner.classList.add(model.banner.tone);
      banner.hidden = false;
      if (model.banner.tone === "error") banner.setAttribute("role", "alert");
      banner.append(el("strong", undefined, model.banner.title), el("span", "detail", model.banner.detail ?? ""));
    }
  };

  /* Query */

  const showQueryError = (error: string | null, at?: number) => {
    queryError.replaceChildren();
    queryError.hidden = !error;
    queryInput.setAttribute("aria-invalid", String(Boolean(error)));
    if (!error) return;
    queryError.append(el("strong", undefined, at === undefined ? error : `${error} (at character ${at + 1})`));
    if (at !== undefined) {
      const q = queryInput.value;
      const where = el("code", "where");
      where.append(q.slice(0, at), el("mark", undefined, q.slice(at, at + 1) || " "), q.slice(at + 1));
      queryError.append(where);
    }
  };

  const setResults = (hits: QueryHit[] | null) => {
    results = hits
      ? {
          hits,
          body: hits.length
            ? createJsonTree(
                ctx,
                hits.map((h) => h.value),
                // A computed result (a slice, map…) is not located at its path: paths copied inside it stay relative to it.
                { labels: hits.map(hitLabel), paths: hits.map((h) => (h.computed ? undefined : h.path)) },
              )
            : { render: () => view.replaceChildren(el("p", "empty", "No result.")), filter: () => null },
        }
      : null;
    backBtn.hidden = copyResultsBtn.hidden = !hits;
    if (!hits) queryStatus.textContent = "";
    if (mode === "raw" && hits) mode = "parsed";
    valueChanged();
    render();
  };

  const runQueryText = (q: string): { ok: boolean; error?: string; count?: number; truncated?: true } => {
    if (!hasTools()) return { ok: false, error: "Queries need a JSON, YAML or JSON Lines document that parses." };
    if (!q.trim()) {
      showQueryError(null);
      setResults(null);
      return { ok: true, count: 0 };
    }
    const parsed = parseQuery(q);
    if (!parsed.ok) {
      showQueryError(parsed.error, parsed.at);
      return { ok: false, error: `${parsed.error} (at character ${parsed.at + 1})` };
    }
    showQueryError(null);
    let hits: QueryHit[];
    let truncated: boolean;
    try {
      ({ hits, truncated } = runQueryReport(parsed.query, model!.value, MAX_QUERY_RESULTS));
    } catch (e) {
      // A query the evaluator could not finish (a document nested past the call stack): said, not thrown.
      const error = `The query could not run: ${e instanceof RangeError ? "the document is nested too deeply" : e instanceof Error ? e.message : String(e)}`;
      showQueryError(error);
      return { ok: false, error };
    }
    const n = hits.length;
    queryStatus.textContent =
      n >= MAX_QUERY_RESULTS
        ? `First ${MAX_QUERY_RESULTS.toLocaleString("en-US")} results`
        : `${n.toLocaleString("en-US")} result${n === 1 ? "" : "s"}${truncated ? " (stopped early: the query was too expensive)" : ""}`;
    setResults(hits);
    return truncated ? { ok: true, count: n, truncated: true } : { ok: true, count: n };
  };

  const setQueryOpen = (open: boolean) => {
    queryBar.hidden = !open;
    queryBtn.setAttribute("aria-pressed", String(open));
    if (open) queryInput.focus();
    else if (results) {
      showQueryError(null);
      setResults(null);
    }
    app.style.setProperty("--bar-h", `${top.offsetHeight || 48}px`);
  };

  /* Types and Diff panels */

  let openPanel: { id: "types" | "diff"; panel: Panel } | null = null;
  const panelButtons = { types: typesBtn, diff: diffBtn };
  const togglePanel = (id: "types" | "diff") => {
    const closing = openPanel?.id === id;
    openPanel = null;
    panelArea.replaceChildren();
    if (!closing) {
      const panel =
        id === "types"
          ? createTypesPanel(ctx, currentValue)
          : createDiffPanel(ctx, {
              getValue: () => model?.value,
              fetchText: services.fetchText ? (url) => services.fetchText!(url) : undefined,
              trusted,
            });
      openPanel = { id, panel };
      panelArea.append(panel.el);
    }
    panelArea.hidden = !openPanel;
    for (const [key, b] of Object.entries(panelButtons)) b.setAttribute("aria-pressed", String(openPanel?.id === key));
  };

  /* Events */

  parsedBtn.addEventListener("click", () => {
    if (mode === "parsed" || !body) return;
    mode = "parsed";
    render();
  });
  rawBtn.addEventListener("click", () => {
    if (mode === "raw") return;
    mode = "raw";
    render();
  });
  tableBtn.addEventListener("click", () => {
    if (mode === "table" || !records) return;
    mode = "table";
    render();
  });
  expandBtn.addEventListener("click", () => activeBody()?.expandAll?.());
  collapseBtn.addEventListener("click", () => activeBody()?.collapseAll?.());
  wrapBtn.addEventListener("click", () => {
    const on = !app.classList.contains("wrap");
    app.classList.toggle("wrap", on);
    wrapBtn.setAttribute("aria-pressed", String(on));
  });
  copyBtn.addEventListener("click", async () => {
    const c = model?.copy;
    toast((await copy(c ? c.text() : text)) ? (c?.done ?? "Copied the raw text.") : "Could not copy.");
  });
  downloadBtn.addEventListener("click", () => {
    const d = model?.download;
    const blob = new Blob([d ? d.text() : text], { type: d?.type ?? "text/plain" });
    const href = URL.createObjectURL(blob);
    const a = el("a");
    a.href = href;
    a.download = d?.name ?? downloadName(input.url, format);
    app.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  });
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  const applyFilter = () => {
    const active = activeBody();
    if (!active) return;
    filterBody(active);
  };
  search.addEventListener("input", () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(applyFilter, 150);
  });
  search.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      clearTimeout(filterTimer);
      applyFilter();
    } else if (event.key === "Escape" && search.value) {
      // Handled here: the document's Escape (closing the AI drawer) must not run as well.
      event.preventDefault();
      search.value = "";
      applyFilter();
    }
  });
  queryBtn.addEventListener("click", () => setQueryOpen(queryBtn.getAttribute("aria-pressed") !== "true"));
  runBtn.addEventListener("click", () => runQueryText(queryInput.value));
  queryInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      runQueryText(queryInput.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (results) {
        showQueryError(null);
        setResults(null);
      } else setQueryOpen(false);
    }
  });
  backBtn.addEventListener("click", () => {
    showQueryError(null);
    setResults(null);
    queryInput.focus();
  });
  copyResultsBtn.addEventListener("click", async () => {
    if (!results) return;
    const n = results.hits.length;
    toast(
      (await copy(pretty(results.hits.map((h) => h.value))))
        ? `Copied ${n.toLocaleString("en-US")} result${n === 1 ? "" : "s"} as JSON.`
        : "Could not copy.",
    );
  });
  typesBtn.addEventListener("click", () => togglePanel("types"));
  diffBtn.addEventListener("click", () => togglePanel("diff"));

  setup();
  showBanner();
  render();

  return {
    snapshot: () => ({
      url: input.url,
      format,
      contentType: input.contentType,
      text,
      ...(model?.ok && model.tools ? { value: model.value } : {}),
    }),
    applyQuery(q) {
      if (!hasTools()) return runQueryText(q);
      if (queryBtn.getAttribute("aria-pressed") !== "true") setQueryOpen(true);
      queryInput.value = q;
      return runQueryText(q);
    },
    aiNonce: () => ai?.nonce ?? null,
    closeAi,
  };
}
