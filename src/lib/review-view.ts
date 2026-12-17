import { browser } from "wxt/browser";
import { FORGE_KEY, type ForgeSettings, forges } from "./forge";
import { fetchRepoFiles } from "./page/repo-files";
import { packageLinks, manifestEcosystem, type RepoHost } from "./repo-deps";
import { el, STYLE } from "./repo-deps-view";
import {
  type DiffCache,
  categories,
  compareManifest,
  type MountedFile,
  pathMatch,
  readReview,
  type ReviewSnapshot,
  stages,
} from "./review";

const css =
  STYLE +
  `
:host{margin:10px 0;color-scheme:inherit}
.box{font-size:13px}
header{align-items:center;padding:10px 12px}
h2{display:flex;align-items:center;gap:7px}
.brand{font:700 13px ui-monospace,monospace;color:var(--rd-link)}
main{padding:10px 12px}
main>.muted{margin-top:7px}
main>.row:not(:first-child){margin-top:8px}
.tree>details{padding:6px 0}
.tree details details{margin-left:14px}
.tree .line{padding:8px 6px 8px 12px}
.hint + .hint{margin-left:10px}
.row label{display:flex;align-items:center;gap:4px}
.row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.line{padding:5px 0;border-top:1px solid var(--rd-border)}
.tree{max-height:42vh;overflow:auto}
summary{font-weight:600}
input[type=search]{flex:1}
input[type=checkbox]{accent-color:var(--rd-link)}
.path{font:12px ui-monospace,monospace;text-align:left;overflow-wrap:anywhere;flex:1;min-width:120px}
.hint,.path{color:var(--rd-link);border:0;padding:2px;background:transparent}
.hint{font-size:12px}
.current{background:var(--rd-bg-2)}
.muted{color:var(--rd-muted);font-size:12px}
progress{accent-color:var(--rd-link);width:80px}
`;
const button = (text: string, click: () => void, cls = "") => {
  const b = el("button", { type: "button", class: cls }, text);
  b.onclick = click;
  return b;
};
const hash = (text: string) => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
};
function highlight(node: HTMLElement) {
  node.scrollIntoView({ block: "center" });
  node.animate(
    [
      { outline: "3px solid #0891b2", outlineOffset: "-3px" },
      { outline: "3px solid transparent", outlineOffset: "-3px" },
    ],
    { duration: 1900 },
  );
}
async function changes(file: MountedFile) {
  const anchor = file.node.querySelector<HTMLAnchorElement>('a[href*="/blob/"], a[href*="/src/commit/"]');
  let head: string | undefined;
  if (anchor && anchor.origin === location.origin && /\/(blob|src\/commit)\/[a-f0-9]{7,64}\//i.test(anchor.pathname)) {
    const raw = anchor.href.replace("/blob/", "/raw/").replace("/src/commit/", "/raw/commit/");
    const [result] = await fetchRepoFiles([{ path: file.path, raw, blob: anchor.href }], 512 * 1024);
    head = result?.text;
  }
  const verified = head !== undefined ? compareManifest(file, head) : null;
  return { items: verified ?? compareManifest(file), partial: !verified };
}

export function reviewController() {
  let panel: HTMLElement | undefined;
  const badges = new Map<HTMLElement, HTMLElement>();
  function removeBadges() {
    for (const badge of badges.values()) badge.remove();
    badges.clear();
  }
  let files: MountedFile[] = [];
  // Large PRs re-render unrelated counters and menus while a review is open.
  // Invalidate only the diff rows under the changed subtree.
  let cache: DiffCache = new WeakMap();
  function invalidate(changes: MutationRecord[]) {
    if (!files.length) return;
    for (const change of changes) {
      let node = change.target instanceof HTMLElement ? change.target : change.target.parentElement;
      while (node) {
        if (cache.delete(node)) break;
        node = node.parentElement;
      }
    }
  }
  let unloaded = 0;
  let signature = "",
    key = "",
    current = "",
    query = "",
    ignore = false,
    showTree = false,
    showFilters = false;
  let progress = new Set<string>();
  const hidden = new Map<HTMLElement, [string, string]>();
  let draw = () => {};
  let visit = (path: string, _line?: string) => {
    current = path;
  };
  let move = (_step: number) => {};
  function restore(node: HTMLElement) {
    const initial = hidden.get(node);
    if (initial) {
      node.style.setProperty("display", ...initial);
      hidden.delete(node);
    }
  }
  function clear() {
    for (const node of hidden.keys()) restore(node);
    removeBadges();
    panel?.remove();
    panel = undefined;
    unloaded = 0;
    cache = new WeakMap();
    files = [];
    signature = key = current = query = "";
    ignore = showTree = showFilters = false;
    progress = new Set();
    draw = () => {};
    visit = () => {};
    move = () => {};
    document.removeEventListener("keydown", keys);
  }
  function keys(e: KeyboardEvent) {
    if (
      !e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      !["j", "k"].includes(e.key) ||
      e.composedPath().some((n) => n instanceof HTMLElement && (n.matches("input,textarea,select") || n.isContentEditable))
    )
      return;
    e.preventDefault();
    move(e.key === "j" ? 1 : -1);
  }
  browser.runtime.onMessage.addListener((message, _sender, respond) => {
    if (message?.type === "devkit:review-read") {
      const snapshot: ReviewSnapshot = {
        key,
        unloaded,
        files: files
          .filter(
            (f) =>
              !hidden.has(f.node) &&
              f.node.isConnected &&
              !f.node.matches("[hidden],[data-folded=true],.js-file:not(.open).Details:not(.Details--on)") &&
              !f.node.querySelector("details[data-file-body]:not([open])"),
          )
          .map(({ node: _node, rows: _rows, ...data }) => data),
      };
      respond(snapshot);
    }
    if (message?.type === "devkit:review-jump") {
      if (message.key === key) visit(message.file, message.line);
      respond(message.key === key);
    }
  });
  function update(site: RepoHost, settings: ForgeSettings, base: string) {
    const adapter = forges[site];
    if (location.pathname.replace(/\/$/, "") === base) {
      const anchor = document.querySelector(
        ".gh-header, .merge-request-details, .issuable-meta, .pull-header, .issue-title, main h1, .repository.issue h1",
      );
      if (!anchor || panel?.isConnected) return;
      panel = document.createElement("devkit-review");
      panel
        .attachShadow({ mode: "open" })
        .append(el("style", {}, css), el("a", { href: base + adapter.changes }, "Open changes with devkit review →"));
      anchor.after(panel);
      return;
    }
    const next = readReview(site, document, cache);
    const first = next.reduce<MountedFile | undefined>(
      (earliest, f) => (!earliest || earliest.node.compareDocumentPosition(f.node) & Node.DOCUMENT_POSITION_PRECEDING ? f : earliest),
      undefined,
    );
    if (!first) {
      clear();
      return;
    }
    const revision = document.querySelector<HTMLElement>("[data-head-sha], [data-after-commit]")?.dataset;
    const commit =
      revision?.headSha ??
      revision?.afterCommit ??
      first.node
        .querySelector<HTMLAnchorElement>('a[href*="/blob/"], a[href*="/src/commit/"]')
        ?.href.match(/\/(?:blob|src\/commit)\/([a-f0-9]{40})\//)?.[1];
    const stamps = next.map((f) => hash(JSON.stringify([commit, f.path, f.hunks])));
    const listed =
      document.querySelectorAll('[data-tree-entry-type="file"], #diff-file-tree a[href^="#diff-"]').length ||
      document.querySelectorAll('[role="tree"] a[href*="#diff-"]').length;
    unloaded = Math.max(0, listed - next.length);
    const nextSignature = JSON.stringify([unloaded, next.map((f, i) => [stamps[i], f.discussion, f.partial])]);
    if (panel?.isConnected && nextSignature === signature && next.every((f, i) => f.node === files[i]?.node)) {
      for (const [i, f] of next.entries()) files[i]!.rows = f.rows;
      return;
    }
    for (const node of hidden.keys()) restore(node);
    removeBadges();
    panel?.remove();
    signature = nextSignature;
    files = next;
    key = location.origin + base + "@" + signature;
    const storeKey = "review:" + hash(location.origin + base);
    const byFile = new Map(next.map((f, i) => [f, stamps[i]!]));
    const id = (f: MountedFile) => byFile.get(f)!;
    const host = document.createElement("devkit-review");
    panel = host;
    const shadow = host.attachShadow({ mode: "open" });
    const box = el("section", { class: "box", "aria-label": "Code review" });
    shadow.append(el("style", {}, css), box);
    const open = (mode: string, file = "") =>
      browser.runtime.sendMessage({ type: "devkit:review-open", mode, file }).catch(() => undefined);
    const counts = el("span", { class: "muted" });
    const bar = el("progress", { max: String(files.length) });
    const prefs = { ...settings, hidden: [...settings.hidden] };
    const save = () => {
      draw();
      return browser.storage.local.set({ [FORGE_KEY]: prefs });
    };
    const list = el("div", { class: "tree" });
    const menu = el("div", { class: "row" });
    const search = el("input", { type: "search", placeholder: "Path, folder or *.ts", "aria-label": "Filter files", value: query });
    search.oninput = () => {
      query = search.value;
      draw();
    };
    const focus = button("Focus mode", () => {
      prefs.hidden = prefs.hidden.length ? [] : categories.filter((c) => c !== "Source" && c !== "Config");
      ignore = false;
      void save();
    });
    const guided = button("Guided review", () => {
      showTree = !showTree;
      draw();
    });
    const filter = button("Filters", () => {
      showFilters = !showFilters;
      draw();
    });
    const summary = el("div", { class: "muted", "aria-live": "polite" });
    const reset = button("Show all", () => {
      ignore = true;
      query = search.value = "";
      draw();
    });
    const packages = el("div");
    const controls = el("div", { class: "row" }, focus, filter, search, reset);
    box.append(
      el(
        "header",
        {},
        el("h2", {}, el("span", { class: "brand" }, "</>"), "devkit Review"),
        bar,
        counts,
        el("span", { class: "by" }, "Alt J / K"),
        button("↑", () => move(-1)),
        button("↓", () => move(1)),
        guided,
        button("AI review", () => open("review")),
        button("Settings", () => browser.runtime.sendMessage({ type: "devkit:forge-options" })),
      ),
      el("main", {}, controls, menu, summary, packages, list),
    );
    for (const c of categories) {
      const count = files.filter((f) => f.category === c).length;
      if (!count) continue;
      const check = el("input", { type: "checkbox" });
      check.checked = prefs.hidden.includes(c);
      check.onchange = () => {
        prefs.hidden = check.checked ? [...prefs.hidden, c] : prefs.hidden.filter((v) => v !== c);
        ignore = false;
        void save();
      };
      menu.append(el("label", {}, check, ` Hide ${c} (${count})`));
    }
    const pattern = el("input", {
      type: "text",
      placeholder: "Hide paths: *.snap, vendor/*",
      value: prefs.pattern,
      "aria-label": "Hide path patterns",
    });
    pattern.onchange = () => {
      prefs.pattern = pattern.value;
      ignore = false;
      void save();
    };
    menu.append(pattern);
    const visible = () => files.filter((f) => !hidden.has(f.node));
    visit = (path, line) => {
      const f = files.find((v) => v.path === path);
      if (!f) return;
      current = path;
      if (hidden.has(f.node)) {
        ignore = true;
        query = search.value = "";
      }
      draw();
      const target = line ?? f.hunks.flatMap((h) => h.lines).find((l) => l.change !== " ")?.id;
      highlight((target && f.rows.get(target)) || f.node);
    };
    move = (step) => {
      const shown = visible();
      if (!shown.length) return;
      const i = shown.findIndex((f) => f.path === current);
      const f = shown[i < 0 ? (step === 1 ? 0 : shown.length - 1) : (i + step + shown.length) % shown.length]!;
      visit(f.path, f.hunks.flatMap((h) => h.lines).find((l) => l.change !== " ")?.id);
    };
    // Inline controls live outside the native headers and disappear with the guided view.
    const addBadge = (f: MountedFile) => {
      const badge = document.createElement("devkit-review-file");
      const strip = el("div", { class: "box row", style: "padding:5px 10px" }, el("span", { class: "tag" }, f.category));
      for (const hint of f.hints) strip.append(button(hint.label, () => visit(hint.target ?? f.path, hint.line), "hint"));
      strip.append(
        el("span", { style: "margin-left:auto" }),
        button("Explain", () => open("explain", f.path)),
        button("AI review", () => open("review", f.path)),
        button("Back to review", () => highlight(host)),
      );
      badge.attachShadow({ mode: "open" }).append(el("style", {}, css), strip);
      (f.node.closest("copilot-diff-entry") ?? f.node).before(badge);
      badges.set(f.node, badge);
    };
    draw = () => {
      let protectedCount = 0;
      for (const f of files) {
        const hide =
          (query.trim() && !pathMatch(f.path, query)) ||
          (!ignore && (prefs.hidden.includes(f.category) || pathMatch(f.path, prefs.pattern)));
        if (hide && f.discussion) protectedCount++;
        if (hide && !f.discussion) {
          if (!hidden.has(f.node))
            hidden.set(f.node, [f.node.style.getPropertyValue("display"), f.node.style.getPropertyPriority("display")]);
          f.node.style.setProperty("display", "none", "important");
        } else restore(f.node);
      }
      const shown = visible();
      if (showTree) {
        for (const f of files) {
          const badge = badges.get(f.node);
          if (hidden.has(f.node)) {
            badge?.remove();
            badges.delete(f.node);
          } else if (!badge?.isConnected) addBadge(f);
        }
      } else removeBadges();
      const done = files.filter((f) => progress.has(id(f))).length;
      counts.textContent = `${done} / ${files.length} reviewed`;
      bar.value = done;
      summary.textContent =
        `${shown.length} visible · ${hidden.size} hidden · +${shown.reduce((n, f) => n + f.added, 0)} −${shown.reduce((n, f) => n + f.removed, 0)} · Loaded changes only` +
        (unloaded ? ` · ${unloaded} file${unloaded === 1 ? "" : "s"} not loaded` : "") +
        (protectedCount ? ` · Kept ${protectedCount} with discussions visible` : "") +
        (files.some((f) => f.partial) ? " · Some diffs unavailable or incomplete" : "");
      menu.hidden = !showFilters;
      list.hidden = !showTree;
      guided.setAttribute("aria-pressed", String(showTree));
      filter.setAttribute("aria-pressed", String(showFilters));
      focus.setAttribute("aria-pressed", String(!ignore && !!prefs.hidden.length));
      reset.hidden = !hidden.size && !query && !protectedCount;
      const scrollTop = list.scrollTop;
      list.replaceChildren();
      if (!showTree) return;
      list.append(
        el("p", { class: "muted" }, "Suggested order and hints are local heuristics. Checks are saved on this device."),
        button("Guided AI review", () => open("guided")),
      );
      stages.forEach((stage, i) => {
        const group = shown.filter((f) => f.stage === i);
        if (!group.length) return;
        const section = el("details", { open: "" }, el("summary", {}, stage + " · " + group.length));
        const folders = new Map<string, HTMLElement>();
        for (const f of group) {
          const dir = f.path.slice(0, f.path.lastIndexOf("/") + 1);
          if (!folders.has(dir)) {
            const folder = dir ? el("details", { open: "" }, el("summary", { class: "muted" }, dir)) : section;
            if (dir) section.append(folder);
            folders.set(dir, folder);
          }
          const checked = el("input", { type: "checkbox", "aria-label": "Reviewed " + f.path });
          checked.checked = progress.has(id(f));
          checked.onchange = () => {
            if (checked.checked) progress.add(id(f));
            else progress.delete(id(f));
            browser.storage.local.set({ [storeKey]: [...progress].slice(-3000) });
            draw();
          };
          const row = el(
            "div",
            { class: "line" + (current === f.path ? " current" : "") },
            el(
              "div",
              { class: "row" },
              checked,
              button(f.path.slice(dir.length), () => visit(f.path), "path"),
              el("span", { class: "tag" }, f.category),
              el("span", { class: "muted" }, f.partial ? "Partial" : `+${f.added} −${f.removed}`),
              button("Explain", () => open("explain", f.path)),
              button("AI review", () => open("review", f.path)),
            ),
          );
          for (const hint of f.hints) row.append(button(hint.label, () => visit(hint.target ?? f.path, hint.line), "hint"));
          folders.get(dir)!.append(row);
        }
        list.append(section);
      });
      list.scrollTop = scrollTop;
    };
    draw();
    const outer = badges.get(first.node) ?? first.node.closest("copilot-diff-entry") ?? first.node;
    outer.before(host);
    document.addEventListener("keydown", keys);
    browser.storage.local.get(storeKey).then((s) => {
      if (panel !== host) return;
      progress = new Set((s[storeKey] as string[]) ?? []);
      draw();
    });
    for (const f of files.filter((f) => manifestEcosystem(f.path))) {
      const section = el("details", { open: "" }, el("summary", {}, "Dependency changes · " + f.path));
      packages.append(section);
      changes(f).then(({ items, partial }) => {
        if (panel !== host) return;
        if (partial || !items) section.append(el("span", { class: "muted" }, "Partial diff · load the full manifest to verify changes"));
        for (const d of items ?? []) {
          const label =
            d.before === undefined ? "+ New dependency" : d.after === undefined ? "− Removed" : d.major ? "~ Major version" : "~ Updated";
          const line = f.hunks.flatMap((h) => h.lines).find((l) => l.change !== " " && l.text.includes(d.name));
          const registry = packageLinks({ ecosystem: manifestEcosystem(f.path)!, name: d.name })[0]!;
          section.append(
            el(
              "div",
              {},
              button([label, d.name, [d.before, d.after].filter(Boolean).join(" → ")].join(" · "), () => visit(f.path, line?.id), "hint"),
              " ",
              el(
                "a",
                { href: registry.url, target: "_blank", rel: "noreferrer noopener", title: d.name + " on " + registry.title },
                registry.label + " ↗",
              ),
            ),
          );
        }
        if (!partial && items?.length === 0) section.remove();
      });
    }
  }
  return {
    invalidate,
    update,
    clear,
    refreshFilters() {
      signature = "";
      ignore = false;
    },
  };
}
