import { browser } from "wxt/browser";
import { defaults, FORGE_KEY, type ForgeSettings, forges, overrideFor } from "../lib/forge";
import { readRepoPage, fetchRepoFiles } from "../lib/page/repo-files";
import { manifestAtUrl, loadRepoDeps, type PackageInfo } from "../lib/repo-deps";
import { boxAnchor, renderDepsBox, fillDepsBox } from "../lib/repo-deps-view";
import { reviewController } from "../lib/review-view";

export default defineUnlistedScript(() => {
  const scope = globalThis as typeof globalThis & { devkitForge?: boolean };
  if (scope.devkitForge) return;
  scope.devkitForge = true;
  let settings: ForgeSettings;
  let key = "",
    box: HTMLElement | undefined,
    revision = 0;
  const review = reviewController();
  function reset() {
    revision++;
    key = "";
    box?.remove();
    box = undefined;
    review.clear();
  }
  async function update() {
    if (!settings || (!settings.review && !settings.packages)) return;
    const forced = overrideFor(settings.domains, location.host);
    if (forced === "off") return;
    const facts = readRepoPage(forced);
    const site = facts.site;
    if (!site) {
      reset();
      return;
    }
    const url = location.href.split("#")[0]!;
    const adapter = forges[site];
    const pr = adapter.review.exec(location.pathname);
    const single = manifestAtUrl(url, site);
    const anchor =
      pr || !settings.packages
        ? null
        : single
          ? document.querySelector(
              '[data-testid="blob-viewer"], .file-holder, .repository.file .file-content, [data-testid="file-content"], .react-code-view, #repo-content-pjax-container, .repository .file-view',
            )
          : /\/blob\//.test(location.pathname)
            ? null
            : boxAnchor(site);
    const next = JSON.stringify([url, site, !!anchor, ...(anchor ? [facts.project, facts.ref, facts.links] : [])]);
    if (next !== key) {
      reset();
      key = next;
    } else {
      if (anchor && box && anchor.nextElementSibling !== box) anchor.after(box);
      if (pr && settings.review) review.update(site, settings, pr[1]!);
      return;
    }
    if (pr && settings.review) review.update(site, settings, pr[1]!);
    if (!anchor) return;
    const token = revision;
    const data = await loadRepoDeps(url, facts, fetchRepoFiles);
    if (!data || token !== revision || location.href.split("#")[0] !== url) return;
    if (!data.manifests.length && !data.failed.length) return;
    box = renderDepsBox(data);
    if (data.failed.length || data.manifests.some((m) => m.error)) {
      const retry = document.createElement("button");
      retry.textContent = "Retry";
      retry.onclick = () => {
        reset();
        schedule();
      };
      box.shadowRoot?.querySelector("header")?.append(retry);
    }
    (single ? anchor : boxAnchor(site))?.after(box);
    if (!settings.enrich) return;
    const deps = data.manifests.flatMap((m) => m.deps.map(({ name, ecosystem, source }) => ({ name, ecosystem, source })));
    const info = (await browser.runtime.sendMessage({ type: "devkit:package-info", deps }).catch(() => null)) as Record<
      string,
      PackageInfo
    > | null;
    if (info && box && revision === token) fillDepsBox(box, info);
  }
  let timer: number | undefined;
  function schedule() {
    if (timer !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      void update();
    }, 180);
  }
  const configure = (value: unknown) => {
    const previous = settings;
    settings = { ...defaults, ...(value as ForgeSettings) };
    if (
      previous &&
      previous.domains === settings.domains &&
      previous.review === settings.review &&
      previous.packages === settings.packages &&
      previous.enrich === settings.enrich
    )
      review.refreshFilters();
    else reset();
    schedule();
  };
  browser.storage.local
    .get([FORGE_KEY, "repoDepsBox"])
    .then((s) => configure(s[FORGE_KEY] ?? { packages: s.repoDepsBox ?? defaults.packages }));
  browser.storage.local.onChanged.addListener((changes) => {
    if (FORGE_KEY in changes) configure(changes[FORGE_KEY]?.newValue);
  });
  new MutationObserver((changes) => {
    review.invalidate(changes);
    schedule();
  }).observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      "data-project-full-path",
      "data-file-path",
      "data-path",
      "href",
      "open",
      "data-line-anchor",
      "data-diff-anchor",
      "data-line-number",
      "data-line-num",
      "data-new-filename",
      "data-file-data",
      "data-folded",
    ],
  });
  document.addEventListener("turbo:load", schedule);
  window.addEventListener("popstate", schedule);
  window.addEventListener("pageshow", schedule);
});
