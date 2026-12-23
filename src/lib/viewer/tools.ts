// The data viewer's Types and Diff panels, for documents parsed to a value (JSON, YAML, JSON Lines).
import type { DiffLine } from "../utils/diff";
import { parseJson } from "../utils/json";
import { jsonText } from "../utils/json-exact";
import { inferShape, type Shape, shapeToJsonSchema, shapeToTypeScript, shapeToZod } from "../utils/schema";
import type { ViewCtx } from "./ctx";
import { diffJsonLines, diffJsonReport, type JsonChange } from "./json-diff";

export interface Panel {
  el: HTMLElement;
  /** The value changed (a query ran, or was cleared): redraw if it matters. */
  refresh(): void;
}

const fmt = (n: number) => n.toLocaleString("en-US");

/** Compact JSON of a value, cut to `max` characters. */
export function preview(value: unknown, max = 120): string {
  let s: string;
  try {
    s = value === undefined ? "undefined" : (jsonText(value) ?? String(value));
  } catch {
    s = String(value);
  }
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** A row of toggle buttons where one is pressed. */
function segmented<T extends string>(
  ctx: ViewCtx,
  label: string,
  options: { id: T; label: string; title?: string }[],
  initial: T,
  onChange: (id: T) => void,
): { el: HTMLElement; value(): T } {
  const seg = ctx.el("div", "seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", label);
  let current = initial;
  const buttons = options.map((o) => {
    const b = ctx.button(o.label, undefined, o.title);
    b.addEventListener("click", () => {
      if (current === o.id) return;
      current = o.id;
      for (const [i, x] of buttons.entries()) x.setAttribute("aria-pressed", String(options[i]!.id === current));
      onChange(current);
    });
    b.setAttribute("aria-pressed", String(o.id === initial));
    return b;
  });
  seg.append(...buttons);
  return { el: seg, value: () => current };
}

/* Types */

type TypesTab = "ts" | "zod" | "schema";

/** TypeScript, Zod and JSON Schema inferred from the current value (the document or the query results). */
export function createTypesPanel(ctx: ViewCtx, getValue: () => unknown): Panel {
  const { el, button } = ctx;
  const panel = el("section", "tool-panel");
  panel.setAttribute("aria-label", "Types");
  let shape: Shape | null = null;
  const code = el("pre", "code");
  code.tabIndex = 0;
  code.setAttribute("aria-label", "Inferred types");
  const output = (tab: TypesTab): string => {
    shape ??= inferShape(getValue());
    if (tab === "zod") return shapeToZod(shape);
    if (tab === "schema") return `${JSON.stringify(shapeToJsonSchema(shape), null, 2)}\n`;
    return shapeToTypeScript(shape);
  };
  const tabs = segmented<TypesTab>(
    ctx,
    "Output",
    [
      { id: "ts", label: "TypeScript" },
      { id: "zod", label: "Zod", title: "A Zod 4 schema" },
      { id: "schema", label: "JSON Schema", title: "JSON Schema, draft 2020-12" },
    ],
    "ts",
    () => draw(),
  );
  const copyBtn = button("Copy", undefined, "Copy the code");
  copyBtn.addEventListener("click", async () => {
    ctx.toast((await ctx.copy(code.textContent ?? "")) ? "Copied the types." : "Could not copy.");
  });
  const head = el("div", "tool-head");
  head.append(
    el("strong", undefined, "Types"),
    tabs.el,
    el("span", "meta", "Inferred from the values: fields missing from some items are optional (up to 1,000 items per array)."),
    el("span", "grow"),
    copyBtn,
  );
  panel.append(head, code);
  const draw = () => {
    code.textContent = output(tabs.value());
  };
  draw();
  return {
    el: panel,
    refresh() {
      shape = null;
      draw();
    },
  };
}

/* Diff */

const KIND_LABELS: Record<JsonChange["kind"], string> = { added: "added", removed: "removed", changed: "changed", type: "type" };
/** Changes and diff lines drawn at most. */
const MAX_SHOWN = 1_000;
const MAX_LINES = 5_000;
const CONTEXT = 3;

/** The line diff with long unchanged runs folded to a few lines of context. */
export function foldLines(lines: DiffLine[], context = CONTEXT): (DiffLine | { kind: "fold"; count: number })[] {
  const out: (DiffLine | { kind: "fold"; count: number })[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i]!.kind !== "same") {
      out.push(lines[i]!);
      i++;
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j]!.kind === "same") j++;
    const run = j - i;
    const head = i === 0 ? 0 : context;
    const tail = j === lines.length ? 0 : context;
    if (run > head + tail + 1) {
      out.push(...lines.slice(i, i + head), { kind: "fold", count: run - head - tail }, ...lines.slice(j - tail, j));
    } else out.push(...lines.slice(i, j));
    i = j;
  }
  return out;
}

export interface DiffPanelOptions {
  /** The document's value: the left side. */
  getValue(): unknown;
  /** Fetches a URL's text; without it, comparing with a URL is off. */
  fetchText?(url: string): Promise<string>;
  /**
   * Whether an event may start a fetch: the viewer passes the user's own events only (`isTrusted`),
   * since the page can script its open shadow root. Defaults to `event.isTrusted`.
   */
  trusted?(event: Event): boolean;
}

/** Compares the document with pasted JSON, or a URL's JSON: a list of changes, or a line diff. */
export function createDiffPanel(ctx: ViewCtx, opts: DiffPanelOptions): Panel {
  const { el, button } = ctx;
  const panel = el("section", "tool-panel");
  panel.setAttribute("aria-label", "Diff");

  const area = el("textarea", "paste");
  area.rows = 5;
  area.spellcheck = false;
  area.placeholder = "Paste JSON to compare with this document (Ctrl+Enter)";
  area.setAttribute("aria-label", "JSON to compare with");
  const url = el("input", "url");
  url.type = "url";
  url.placeholder = "or a URL: https://…";
  url.setAttribute("aria-label", "URL of a JSON document to compare with");
  const fetchBtn = button("Fetch", undefined, "Fetch the URL and compare");
  if (!opts.fetchText) {
    url.disabled = true;
    fetchBtn.disabled = true;
    fetchBtn.title = url.title = "Fetching a URL is not available here: paste the JSON instead.";
  }
  const byIdBtn = button("Match by id", undefined, "Match array items by their id, _id or key field (a heuristic), not by position");
  byIdBtn.setAttribute("aria-pressed", "true");
  const linesBtn = button("Lines", undefined, "Show a line diff of both documents, pretty-printed with sorted keys");
  linesBtn.setAttribute("aria-pressed", "false");
  const compareBtn = button("Compare", "primary");
  const out = el("div", "diff-out");
  out.setAttribute("aria-live", "polite");

  const head = el("div", "tool-head");
  head.append(el("strong", undefined, "Diff"), el("span", "meta", "This document on the left, the other one on the right."));
  const row = el("div", "tool-row");
  row.append(url, fetchBtn, el("span", "grow"), byIdBtn, linesBtn, compareBtn);
  panel.append(head, area, row, out);

  let other: { ok: true; value: unknown } | null = null;

  const message = (text: string, cls = "meta") => out.replaceChildren(el("p", cls, text));

  const changeItem = (c: JsonChange): HTMLElement => {
    const li = el("li");
    const badge = el("span", `kind kind-${c.kind}`, KIND_LABELS[c.kind]);
    const path = button(c.path, "key path", `${c.path} (click to copy the path)`);
    path.addEventListener("click", async () => {
      ctx.toast((await ctx.copy(c.path)) ? `Copied ${c.path}` : "Could not copy the path.");
    });
    li.append(badge, path);
    if (c.kind === "added") li.append(el("span", "val add", preview(c.after)));
    else if (c.kind === "removed") li.append(el("span", "val del", preview(c.before)));
    else li.append(el("span", "val del", preview(c.before)), el("span", "arrow", " → "), el("span", "val add", preview(c.after)));
    return li;
  };

  const draw = () => {
    if (!other) return;
    const a = opts.getValue();
    const b = other.value;
    if (linesBtn.getAttribute("aria-pressed") === "true") {
      let lines: DiffLine[];
      try {
        lines = diffJsonLines(a, b);
      } catch (e) {
        return message(e instanceof Error ? `${e.message}: use the list of changes.` : String(e), "err");
      }
      const changed = lines.filter((l) => l.kind !== "same").length;
      const list = el("div", "lines");
      list.setAttribute("aria-label", "Line diff");
      const folded = foldLines(lines);
      for (const l of folded.slice(0, MAX_LINES)) {
        if (l.kind === "fold") list.append(el("div", "dl fold", `… ${fmt(l.count)} unchanged line${l.count === 1 ? "" : "s"}`));
        else list.append(el("div", `dl ${l.kind}`, `${l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "} ${l.text}`));
      }
      out.replaceChildren(
        el("p", "meta", changed ? `${fmt(changed)} line${changed === 1 ? "" : "s"} differ.` : "The documents are the same."),
        list,
      );
      if (folded.length > MAX_LINES) out.append(el("p", "meta", `First ${fmt(MAX_LINES)} lines shown.`));
      return;
    }
    const report = diffJsonReport(a, b, { matchById: byIdBtn.getAttribute("aria-pressed") === "true" });
    const n = report.changes.length;
    const summary = el(
      "p",
      "meta",
      n
        ? `${fmt(n)}${report.truncated ? "+" : ""} change${n === 1 ? "" : "s"}${report.truncated ? " (stopped there)" : ""}.`
        : "No difference.",
    );
    out.replaceChildren(summary);
    if (report.matchedById)
      out.append(
        el(
          "p",
          "note",
          "Array items were matched by their id, _id or key field: a heuristic. Turn off Match by id to compare by position.",
        ),
      );
    if (n) {
      const list = el("ul", "changes");
      list.append(...report.changes.slice(0, MAX_SHOWN).map(changeItem));
      out.append(list);
      if (n > MAX_SHOWN) out.append(el("p", "meta", `First ${fmt(MAX_SHOWN)} changes shown.`));
    }
  };

  const compareText = (text: string) => {
    if (!text.trim()) {
      other = null;
      return message("Paste JSON or fetch a URL to compare.");
    }
    const parsed = parseJson(text);
    if (!parsed.ok) {
      other = null;
      return message(`Invalid JSON${parsed.line ? ` at line ${parsed.line}, column ${parsed.column}` : ""}: ${parsed.error}`, "err");
    }
    other = { ok: true, value: parsed.value };
    draw();
  };

  /** Bumped by every fetch and every pasted comparison: only the latest one may show its result. */
  let seq = 0;
  const comparePasted = () => {
    seq++;
    if (opts.fetchText) fetchBtn.disabled = false;
    compareText(area.value);
  };
  compareBtn.addEventListener("click", comparePasted);
  area.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      comparePasted();
    }
  });
  const fetchAndCompare = async (event: Event) => {
    if (!opts.fetchText || !url.value.trim()) return;
    if (!(opts.trusted ? opts.trusted(event) : event.isTrusted)) return;
    // A newer fetch (Enter while one is in flight) wins: an older one that ends later is ignored.
    const id = ++seq;
    fetchBtn.disabled = true;
    message("Fetching…");
    try {
      const text = await opts.fetchText(url.value.trim());
      if (id !== seq) return;
      area.value = text;
      compareText(text);
    } catch (e) {
      if (id !== seq) return;
      other = null;
      message(e instanceof Error ? e.message : String(e), "err");
    } finally {
      if (id === seq) fetchBtn.disabled = false;
    }
  };
  fetchBtn.addEventListener("click", fetchAndCompare);
  url.addEventListener("keydown", (event) => {
    if (event.key === "Enter") fetchAndCompare(event);
  });
  for (const toggle of [byIdBtn, linesBtn])
    toggle.addEventListener("click", () => {
      toggle.setAttribute("aria-pressed", String(toggle.getAttribute("aria-pressed") !== "true"));
      byIdBtn.disabled = linesBtn.getAttribute("aria-pressed") === "true";
      draw();
    });

  return { el: panel, refresh: draw };
}
