// The "Dependencies" box the content script puts on supported repository pages, below the README. Plain DOM
// in a shadow root, so the forge's styles do not reach it; it reads their color variables to match light and dark.
import { forges } from "./forge";
import {
  type Dependency,
  groupByKind,
  KIND_LABELS,
  type PackageInfo,
  packageKey,
  packageLinks,
  REGISTRY_NAMES,
  type RepoDeps,
  type RepoHost,
  repoFileUrl,
} from "./repo-deps";

export const BOX_TAG = "devkit-repo-deps";

/**
 * The element the box goes after: the README's outermost container that is not shared with the file listing, or
 * the listing's container when the folder has no README. Null while the page has rendered neither.
 */
export function boxAnchor(host: RepoHost, root: ParentNode = document): Element | null {
  const listing = root.querySelector(forges[host].listing);
  const readme = [...root.querySelectorAll(forges[host].readme)].find((r) => !listing?.contains(r)) ?? null;
  if (readme) {
    if (!listing) return readme;
    let at: Element = readme;
    while (at.parentElement && !at.parentElement.contains(listing)) at = at.parentElement;
    return at;
  }
  return listing?.parentElement ?? listing;
}

export const STYLE = `
:host {
  display: block;
  margin: 16px 0;
  --rd-fg: var(--fgColor-default, var(--gl-text-color-default, var(--color-text, #1f2328)));
  --rd-muted: var(--fgColor-muted, var(--gl-text-color-subtle, #59636e));
  --rd-link: var(--fgColor-accent, var(--gl-link-color-default, #0969da));
  --rd-border: var(--borderColor-default, var(--gl-border-color-default, #d1d9e0));
  --rd-bg: var(--bgColor-default, var(--gl-background-color-default, var(--color-box-body, #ffffff)));
  --rd-bg-2: var(--bgColor-muted, var(--gl-background-color-subtle, #f6f8fa));
}
@media (prefers-color-scheme: dark) {
  :host {
    --rd-fg: var(--fgColor-default, var(--gl-text-color-default, #f0f6fc));
    --rd-muted: var(--fgColor-muted, var(--gl-text-color-subtle, #9198a1));
    --rd-link: var(--fgColor-accent, var(--gl-link-color-default, #4493f8));
    --rd-border: var(--borderColor-default, var(--gl-border-color-default, #3d444d));
    --rd-bg: var(--bgColor-default, var(--gl-background-color-default, #0d1117));
    --rd-bg-2: var(--bgColor-muted, var(--gl-background-color-subtle, #151b23));
  }
}
.box { border: 1px solid var(--rd-border); border-radius: 6px; background: var(--rd-bg); color: var(--rd-fg);
  font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif; overflow: hidden; }
input,select,button {font:inherit;color:inherit;background:var(--rd-bg); border:1px solid var(--rd-border); border-radius:6px; padding:4px 9px;min-width:0}
button,summary,select{cursor:pointer}
button:hover,button[aria-pressed=true]{color:var(--rd-link);border-color:currentColor}
button:disabled{opacity:.55;cursor:default}
summary h4 {display:inline}
details {margin-top:8px}
[hidden]{display:none!important}
header { flex-wrap:wrap;display: flex; align-items: baseline; gap: 8px; padding: 8px 16px; border-bottom: 1px solid var(--rd-border); background: var(--rd-bg-2); }
h2 { margin: 0; font-size: 14px; font-weight: 600; }
header .by { margin-left: auto; color: var(--rd-muted); font-size: 12px; }
.manifest { padding: 8px 16px 12px; }
.manifest + .manifest { border-top: 1px solid var(--rd-border); }
h3 { margin: 4px 0; font-size: 13px; font-weight: 600; }
h4 { margin: 10px 0 4px; font-size: 12px; font-weight: 600; color: var(--rd-muted); }
a { color: var(--rd-link); text-decoration: none; }
a:hover { text-decoration: underline; }
ul { max-height: min(60vh, 640px); overflow:auto; list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 2px 24px; }
li { min-width: 0; padding: 3px 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 6px; }
.name { font-weight: 600; }
code, .ver { font: 12px ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; color: var(--rd-muted); }
.desc { flex-basis: 100%; color: var(--rd-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.links { display: inline-flex; gap: 6px; font-size: 11px; }
.links a { color: var(--rd-muted); }
.links a:hover { color: var(--rd-link); }
.tag { font-size: 11px; color: var(--rd-muted); border: 1px solid var(--rd-border); border-radius: 999px; padding: 0 6px; }
.meta { color: var(--rd-muted); font-size: 12px; }
`;

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, string> = {}, ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

const link = (href: string, text: string, props: Record<string, string> = {}) =>
  el("a", { href, target: "_blank", rel: "noreferrer noopener", ...props }, text);

function row(dep: Dependency): HTMLLIElement {
  const [main, ...extra] = packageLinks(dep);
  const li = el(
    "li",
    { "data-key": packageKey(dep) },
    link(main!.url, dep.name, { class: "name", title: `${dep.name} on ${main!.title}` }),
  );
  if (dep.version) li.append(el("span", { class: "ver", title: "Requested version" }, dep.version));
  for (const tag of [dep.group, dep.indirect ? "indirect" : "", dep.source ?? ""]) if (tag) li.append(el("span", { class: "tag" }, tag));
  if (extra.length)
    li.append(
      el(
        "span",
        { class: "links" },
        ...extra.map((l) => link(l.url, l.label, { title: l.title, "aria-label": `${dep.name} on ${l.title}` })),
      ),
    );
  li.append(el("span", { class: "desc" }));
  return li;
}

/** Builds the box (a custom element with an open shadow root) for what `loadRepoDeps` found. */
export function renderDepsBox(result: RepoDeps): HTMLElement {
  const host = document.createElement(BOX_TAG);
  const shadow = host.attachShadow({ mode: "open" });
  const total = result.manifests.reduce((s, m) => s + m.deps.length, 0);
  const box = el(
    "section",
    { class: "box", "aria-label": "Dependencies" },
    el("header", {}, el("h2", {}, "Dependencies"), el("span", { class: "meta" }, String(total)), el("span", { class: "by" }, "devkit")),
  );
  const search = el("input", { type: "search", placeholder: "Filter packages", "aria-label": "Filter packages" });
  const kind = el("select", { "aria-label": "Dependency type" }, el("option", { value: "" }, "All types"));
  const filter = () => {
    for (const group of box.querySelectorAll<HTMLElement>("details")) {
      let count = 0;
      for (const row of group.querySelectorAll("li")) {
        row.hidden = !(row.querySelector(".name")?.textContent + " " + row.querySelector(".desc")?.textContent)
          .toLowerCase()
          .includes(search.value.trim().toLowerCase());
        if (!row.hidden) count++;
      }
      group.hidden = !count || (!!kind.value && group.dataset.kind !== kind.value);
    }
  };
  search.oninput = kind.onchange = filter;
  if (total) box.querySelector("header")!.append(search, kind);
  for (const f of result.failed) box.append(el("div", { class: "manifest" }, f.path + " · " + f.reason));
  for (const m of result.manifests) {
    const part = el(
      "div",
      { class: "manifest" },
      el("h3", {}, link(repoFileUrl(result.loc, m.path), m.path), " ", el("span", { class: "meta" }, `${REGISTRY_NAMES[m.ecosystem]}`)),
    );
    if (m.error) part.append(el("p", { class: "meta" }, `Could not read it: ${m.error}`));
    if (m.workspaces.length)
      part.append(
        el(
          "p",
          { class: "meta" },
          "Workspaces: ",
          ...m.workspaces.flatMap((w, i) => {
            const dir = w.split(/[*?{[]/)[0]!.replace(/\/$/, "");
            return [
              i ? ", " : "",
              dir && !dir.split("/").includes("..")
                ? link(repoFileUrl(result.loc, [result.loc.dir, dir].filter(Boolean).join("/"), "tree"), w)
                : el("code", {}, w),
            ];
          }),
        ),
      );
    for (const g of groupByKind(m.deps)) {
      if (!kind.querySelector(`option[value="${g.kind}"]`)) kind.append(el("option", { value: g.kind }, KIND_LABELS[g.kind]));
      part.append(
        el(
          "details",
          { open: "", "data-kind": g.kind },
          el("summary", {}, el("h4", {}, `${KIND_LABELS[g.kind]} (${g.deps.length})`)),
          el("ul", {}, ...g.deps.map(row)),
        ),
      );
    }
    box.append(part);
  }
  shadow.append(el("style", {}, STYLE), box);
  return host;
}

/** Fills in descriptions and latest versions as they arrive. */
export function fillDepsBox(host: HTMLElement, info: Record<string, PackageInfo>) {
  for (const li of host.shadowRoot?.querySelectorAll<HTMLLIElement>("li[data-key]") ?? []) {
    const meta = info[li.dataset.key!];
    if (!meta) continue;
    const desc = li.querySelector(".desc");
    if (desc && meta.description) {
      desc.textContent = meta.description;
      desc.setAttribute("title", meta.description);
    }
    const ver = li.querySelector(".ver");
    if (meta.latest && ver && !li.querySelector(".latest") && ver.textContent !== meta.latest)
      ver.after(el("span", { class: "tag latest", title: "Latest version on the registry" }, `latest ${meta.latest}`));
  }
}
