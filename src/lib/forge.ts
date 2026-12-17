import type { RepoHost } from "./repo-deps";

export interface ForgeAdapter {
  listing: string;
  readme: string;
  files: string;
  review: RegExp;
  changes: string;
}
const tea: ForgeAdapter = {
  listing: "#repo-files-table, .repository.file.list table",
  readme: "#readme, .repository.file.list .file-content.markup",
  files: ".diff-file-box, #diff-file-boxes [data-new-filename]",
  review: /^(.+\/pulls\/\d+)(?:\/files)?\/?$/,
  changes: "/files",
};
export const forges: Record<RepoHost, ForgeAdapter> = {
  github: {
    listing: '[data-testid="directory-content"], table[aria-labelledby="folders-and-files"]',
    readme: '#readme, [data-testid="readme"], article.markdown-body',
    files:
      '[role="region"][aria-labelledby^="heading-"], table[data-diff-anchor], table[aria-label^="Diff for:"], .js-file, [data-details-container-group="file"], [data-testid="diff-file"], [data-testid="diff-entry"], [id^="diff-"][data-file-path], [class*="DiffEntry-module__diffEntryContainer"], [data-testid="diff-file-container"], [data-testid="diff-file-wrapper"], [id^="diff-"]:has(> [class*="DiffFileHeader"])',
    review: /^(.+\/pull\/\d+)(?:\/(?:files|changes)(?:\/[\da-f]+)?)?\/?$/,
    changes: "/files",
  },
  gitlab: {
    listing: "#tree-holder table, .tree-table, [data-testid=tree-table]",
    readme: "article.readme-holder, .readme-holder, #readme",
    files: "diff-file, .diff-file, [data-testid=diff-file]",
    review: /^(.+\/-\/merge_requests\/\d+)(?:\/diffs)?\/?$/,
    changes: "/diffs",
  },
  forgejo: tea,
  gitea: tea,
};
export const FORGE_KEY = "codeHosting";
export interface ForgeSettings {
  packages: boolean;
  review: boolean;
  enrich: boolean;
  domains: string;
  hidden: string[];
  pattern: string;
}
export const defaults: ForgeSettings = { packages: true, review: true, enrich: true, domains: "", hidden: [], pattern: "" };

// One host[:port] per line. A bare host is an exclusion.
export function overrideFor(domains: string, host: string): RepoHost | "off" | undefined {
  for (const entry of domains.toLowerCase().split("\n")) {
    const [name, kind = "off"] = entry.trim().split(/\s+/);
    if (name === host && (kind === "off" || kind === "github" || kind === "gitlab" || kind === "forgejo" || kind === "gitea")) return kind;
  }
}
