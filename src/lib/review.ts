import { forges } from "./forge";
import { type Dependency, manifestEcosystem, parseManifest, type RepoHost } from "./repo-deps";

export const categories = ["Source", "Tests", "Snapshots", "Lockfiles", "Generated", "Docs", "Translations", "Vendor", "Config"] as const;
export type Category = (typeof categories)[number];
export const stages = ["Contracts & migrations", "Logic", "Interfaces & callers", "Configuration & packages", "Tests & supporting files"];
export interface ReviewHint {
  label: string;
  line?: string;
  target?: string;
}
export interface ReviewLine {
  id: string;
  text: string;
  change: "+" | "-" | " ";
}
export interface DiffHunk {
  lines: ReviewLine[];
}
export interface ReviewFile {
  path: string;
  category: Category;
  stage: number;
  added: number;
  removed: number;
  hunks: DiffHunk[];
  hints: ReviewHint[];
  partial: boolean;
  discussion: boolean;
}
export interface ReviewSnapshot {
  key: string;
  unloaded: number;
  files: ReviewFile[];
}
export type MountedFile = ReviewFile & { node: HTMLElement; rows: Map<string, HTMLElement> };

export function classify(path: string): Category {
  if (/(^|\/)(__snapshots__|snapshots)(\/|$)|\.snap$/i.test(path)) return "Snapshots";
  if (/(^|\/)(vendor|node_modules|third[_-]party|vendored)\//i.test(path)) return "Vendor";
  if (/(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock.yaml|[^/]+\.lockb?|go\.sum|packages\.lock\.json)$/i.test(path))
    return "Lockfiles";
  if (/(^|\/)(generated|dist|build|coverage)\/|\.(min|generated|gen|g)\.|\.map$/i.test(path)) return "Generated";
  if (/(^|\/)(__tests__|tests?|specs?|e2e|fixtures|cypress|testing)\/|[._-](test|spec)s?\.|(^|\/)test_|Tests?\.(java|cs|kt)$/.test(path))
    return "Tests";
  if (/(^|\/)(locales?|i18n|l10n|translations?)\/|\.(po|pot)$/i.test(path)) return "Translations";
  if (/(^|\/)docs?\/|\.(mdx?|rst|adoc)$/i.test(path)) return "Docs";
  if (manifestEcosystem(path) || /\.config\.|\.(ya?ml|toml|json|ini)$|(^|\/)Dockerfile/i.test(path)) return "Config";
  return "Source";
}
function stageOf(path: string, category: Category) {
  if (category === "Config") return 3;
  if (category !== "Source") return 4;
  if (/schema|types?\.|\/types\/|migration|\.sql$|\.proto$|interface|contract|graphql/i.test(path)) return 0;
  return /components?\/|views?\/|pages?\/|routes?\/|controller|\.([jt]sx|vue|svelte)$|\b(index|main)\./i.test(path) ? 2 : 1;
}

// Literal search with optional * wildcards, including directory and extension filters.
export function pathMatch(path: string, patterns: string) {
  const name = path.toLowerCase();
  return patterns
    .toLowerCase()
    .split(",")
    .some((p) => {
      if (!p.trim()) return false;
      let from = 0;
      return p
        .trim()
        .split("*")
        .every((part) => {
          const i = name.indexOf(part, from);
          from = i + part.length;
          return i >= 0;
        });
    });
}

// GitHub renders each React diff as a named region. Collapsed files keep the
// heading, but their grid and its accessible name disappear.
function githubPath(node: HTMLElement) {
  const table = node.matches("table") ? node : node.querySelector("table[data-diff-anchor], table[aria-label^='Diff for:']");
  const label = table?.getAttribute("aria-label")?.match(/^Diff for: (.+?)(?: \(showing [\d,-]+ of [\d,]+ items\))?$/)?.[1];
  const heading = node.querySelector('h2 a[href*="#diff-"], h3 a[href*="#diff-"], h4 a[href*="#diff-"]');
  return (label || heading?.textContent)?.replace(/^[\u200e\u200f]|[\u200e\u200f]$/g, "");
}

function pathFor(node: HTMLElement) {
  try {
    if (node.dataset.fileData) {
      const data = JSON.parse(node.dataset.fileData);
      if (typeof data.new_path === "string") return data.new_path as string;
    }
  } catch {
    /* Older GitLab headers expose the path separately. */
  }
  const header = node.querySelector<HTMLElement>("[data-path], [data-file-path], [data-file-name]");
  return (
    node.dataset.newFilename ||
    node.dataset.filePath ||
    node.dataset.fileName ||
    node.dataset.path ||
    header?.dataset.path ||
    header?.dataset.filePath ||
    header?.dataset.fileName ||
    node.closest<HTMLElement>("copilot-diff-entry")?.dataset.filePath ||
    node
      .querySelector(
        ".file-title-name, .file-title a, .diff-file-name a, .rd-diff-file-link, [data-testid=diff-file-name], [class*=DiffFileHeader] a",
      )
      ?.textContent?.trim()
  );
}
function readLines(node: HTMLElement) {
  const rows = new Map<string, HTMLElement>();
  const hunks: DiffHunk[] = [];
  let added = 0,
    removed = 0,
    partial = !!node.querySelector('table[aria-label*="(showing "]');
  let last = 0;
  function append(row: HTMLElement, id: string, change: ReviewLine["change"], text: string) {
    if (rows.has(id)) return;
    const n = Number(id.slice(1));
    if (
      !hunks.length ||
      last === -1 ||
      (n > last + 1 && change !== "-") ||
      row.previousElementSibling?.matches(".rd-hunk-header, .tag-code, .js-expandable-line, .match")
    )
      hunks.push({ lines: [] });
    last = n;
    rows.set(id, row);
    if (change === "+") added++;
    if (change === "-") removed++;
    if (text.length > 4000) partial = true;
    hunks.at(-1)!.lines.push({ id, change, text: text.slice(0, 4000).replace(/\n$/, "") });
  }
  for (const row of node.querySelectorAll<HTMLElement>("tr, [data-diff-line]")) {
    if (row.closest(".discussion, .review-thread, .inline-comments, .add-comment")) continue;
    if (row.querySelector(".diff-hunk-cell,.blob-code-hunk,.blob-hunk,.rd-hunk-header-content,.line_content.match")) {
      last = -1;
      continue;
    }
    // React uses the same L/R anchors in unified and split views. Only keep
    // the right copy of unchanged context, even when old/new numbers differ.
    const anchored = row.querySelectorAll<HTMLElement>("td[data-line-anchor]");
    if (anchored.length) {
      for (const cell of anchored) {
        const id = cell.dataset.lineAnchor?.match(/[LR]\d+$/)?.[0];
        const code = cell.querySelector("[data-diff-text-inner], .diff-text-inner");
        if (!id || !code) continue;
        const mark = cell.querySelector<HTMLElement>("[data-diff-text-marker], .diff-text-marker");
        const marker = mark?.textContent?.trim() || mark?.dataset.diffTextMarker;
        const type = code.closest<HTMLElement>("[data-diff-type]")?.dataset.diffType?.toLowerCase();
        const change = marker === "+" || type === "addition" ? "+" : marker === "-" || type === "deletion" ? "-" : " ";
        if (change === " " && id.startsWith("L")) continue;
        append(row, id, change, code.textContent ?? "");
      }
      continue;
    }
    const numbers = [...row.querySelectorAll<HTMLElement>("[data-line-number], [data-line-num], [data-linenumber], .old_line, .new_line")];
    const num = (cell?: HTMLElement) =>
      Number(cell?.dataset.lineNumber ?? cell?.dataset.lineNum ?? cell?.dataset.linenumber ?? cell?.textContent?.trim());
    const cells = row.querySelectorAll<HTMLElement>(
      "td.blob-code, .rd-line-content, td.line_content, td.lines-code, td[data-code-marker], td[data-diff-type]:not([data-line-number]), td[class*=diffText], td[class*=diff-text], td[data-automation-id=diff-line-code], [data-testid=diff-line-code]",
    );
    for (const [index, cell] of cells.entries()) {
      const marker =
        cell.dataset.codeMarker ??
        cell.querySelector<HTMLElement>("[data-code-marker]")?.dataset.codeMarker ??
        row.querySelector<HTMLElement>("[data-type-marker]")?.dataset.typeMarker;
      const kind = [cell.dataset.change, cell.dataset.diffType, row.dataset.lineType, cell.className, row.className].join(" ");
      const change =
        marker === "-" || marker === "+"
          ? marker
          : /addition|added|\b(new|add)\b|insert/.test(kind)
            ? "+"
            : /deletion|removed|\b(old|del)\b|delete/.test(kind)
              ? "-"
              : " ";
      const n = cells.length > 1 ? num(numbers[index]) : change === "-" ? num(numbers[0]) : num(numbers.at(-1)) || num(numbers[0]);
      if (!n || cell.matches(".empty-cell,.empty,.blob-hunk")) continue;
      const id = (change === "-" ? "L" : "R") + n;
      const text = (cell.querySelector(".blob-code-inner,.rd-line-text,.line,.code-inner,[data-code-marker]") ?? cell).textContent ?? "";
      append(row, id, change, text);
    }
  }
  partial ||=
    (!added && !removed) ||
    !!node.querySelector(".js-diff-load, .diff-truncated, [data-truncated=true], .file-too-large, .diff-file-error:not(:empty)");
  return { hunks, rows, added, removed, partial };
}
const stem = (p: string) =>
  p
    .split("/")
    .at(-1)!
    .replace(/\.[^.]+$/, "")
    .replace(/^test_|[._-](spec|test)s?$|Tests?$/g, "")
    .toLowerCase();
export type DiffCache = WeakMap<HTMLElement, ReturnType<typeof readLines>>;
export function readReview(host: RepoHost, root: ParentNode = document, cache?: DiffCache): MountedFile[] {
  const files: MountedFile[] = [];
  const seen = new Set<string>();
  for (const candidate of root.querySelectorAll<HTMLElement>(forges[host].files)) {
    const react = host === "github" && candidate.matches('table, [role="region"]');
    const node = react ? (candidate.closest<HTMLElement>('[role="region"]') ?? candidate) : candidate;
    const path = react ? githubPath(node) : pathFor(node);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    const category = classify(path);
    const data = cache?.get(node) ?? readLines(node);
    cache?.set(node, data);
    const hints: ReviewHint[] = [];
    const line = data.hunks.flatMap((h) => h.lines).find((l) => l.change !== " " && /\b(export|public|interface|trait)\b/.test(l.text));
    if (line) hints.push({ label: "Public interface changed", line: line.id });
    if (/migration|\.sql$/i.test(path)) hints.push({ label: "Database migration" });
    if (data.removed >= 80) hints.push({ label: "Large deletion" });
    if (category === "Generated") hints.push({ label: "Generated file" });
    const discussion = !!node.querySelector(
      ".review-thread, .discussion, .inline-comments .comment, .add-comment .comment, .notes_holder .note, [data-testid*=discussion], [data-testid*=thread], textarea:focus",
    );
    files.push({ path, category, node, ...data, stage: stageOf(path, category), hints, discussion });
  }
  const tests = new Map(files.filter((f) => f.category === "Tests").map((f) => [stem(f.path), f.path]));
  for (const file of files)
    if (file.category === "Source") {
      const target = tests.get(stem(file.path));
      file.hints.push({ label: target ? "Related test found" : "No matching test detected", target });
    }
  return files.sort((a, b) => a.stage - b.stage || a.path.localeCompare(b.path));
}

export interface PackageChange {
  name: string;
  before?: string;
  after?: string;
  major: boolean;
}
export function packageChanges(before: Dependency[], after: Dependency[]): PackageChange[] {
  const byName = (deps: Dependency[]) => new Map(deps.map((d) => [d.name, d.version || "unversioned"]));
  const a = byName(before),
    b = byName(after);
  const major = (v?: string) => v?.match(/^[~^v= ]*(\d+)\./)?.[1];
  return [...new Set([...a.keys(), ...b.keys()])]
    .filter((name) => a.get(name) !== b.get(name))
    .map((name) => {
      const before = a.get(name),
        after = b.get(name);
      return { name, before, after, major: !!major(before) && !!major(after) && major(before) !== major(after) };
    });
}

/** Reconstruct the old manifest from a matching head file and the loaded patch. */
export function compareManifest(file: ReviewFile, head?: string) {
  const lines = file.hunks.flatMap((h) => h.lines);
  if (!lines.length || file.partial) return null;
  const current = head?.split(/\r?\n/) ?? [];
  const before: string[] = [];
  let next = 1;
  for (const l of lines) {
    const n = Number(l.id.slice(1));
    const gap = l.change === "-" ? n - before.length - 1 : n - next;
    if (gap < 0) return null;
    if (gap && next - 1 + gap > current.length) return null;
    for (let i = 0; i < gap; i++) before.push(current[next - 1 + i]!);
    next += gap;
    if (l.change !== "+") before.push(l.text);
    if (l.change !== "-") {
      if (head !== undefined && current[next - 1] !== l.text) return null;
      next++;
    }
  }
  for (let i = next - 1; i < current.length; i++) before.push(current[i]!);
  const after =
    head ??
    lines
      .filter((l) => l.change !== "-")
      .map((l) => l.text)
      .join("\n");
  const parse = (text: string) => (text.trim() ? parseManifest(file.path, text) : { deps: [], error: undefined });
  const a = parse(before.join("\n")),
    b = parse(after);
  if (a.error || b.error) return null;
  return packageChanges(a.deps, b.deps);
}
