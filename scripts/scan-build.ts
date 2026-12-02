// Scans the built extension for code the Chrome Web Store reads as obfuscated or remotely loaded, so a
// release never ships what a reviewer would reject (the store once flagged minified core-js in axe-core).
// Three kinds of rules:
// - fail: never allowed (string-built `javascript:` URLs, ActiveXObject, document.write of a script,
//   obfuscator identifiers, long escape runs, remote code…);
// - count: dynamic code that bundled libraries legitimately carry (eval, new Function…), allowed up to the
//   maximum in scripts/scan-build.allow.json, keyed by rule since chunk names are hashed;
// - report: only printed (atob).
// CLI: `node scripts/scan-build.ts [dir]` scans .output/chrome-mv3 (or `dir`) and exits 1 on a failure.
import { readdirSync, readFileSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";

export type Severity = "fail" | "count" | "report";

export interface Finding {
  rule: string;
  severity: Severity;
  file: string;
  line: number;
  column: number;
  /** The matched text with some code around it, on one line. */
  context: string;
}

interface Rule {
  id: string;
  severity: Severity;
  pattern: RegExp;
  /** Which files the rule reads: JavaScript, HTML or both. */
  on?: "js" | "html";
  /** Extra condition on the match, for rules a regex alone cannot express. */
  where?: (text: string, index: number, match: RegExpExecArray) => boolean;
  /** Only for files with this name (the built name, without the folder). */
  only?: string;
}

const NUM = String.raw`(?:0x[0-9a-f]+|\d+)`;

export const RULES: Rule[] = [
  // `"java" + "script:"` built from pieces: how core-js hid a javascript: URL, and what reviewers flag.
  { id: "java-concat", severity: "fail", pattern: /(["'`])java\1\s*\+/g },
  { id: "java-concat", severity: "fail", pattern: /\+\s*(["'`])(?:java)?script:\1/g },
  { id: "activex", severity: "fail", pattern: /\bActiveXObject\b/g },
  // document.write / writeln of a script tag.
  { id: "write-script", severity: "fail", pattern: /\.write(?:ln)?\s*\([\s\S]{0,120}?<\s*\/?\s*script/gi },
  // A script tag built from pieces: `"<" + "script" + ">"`, or `"<" + x + ">"` where the file sets `x = "script"`.
  {
    id: "script-tag-concat",
    severity: "fail",
    pattern: /(["'`])<\/?\1\s*\+\s*([\w$.]+|(["'`])\/?script\3)\s*\+\s*(["'`])>\4/gi,
    where: (text, _index, m) => {
      const middle = m[2] ?? "";
      if (/script/i.test(middle)) return true;
      const name = middle.split(".").at(-1)!.replace(/\$/g, "\\$");
      return new RegExp(String.raw`(?<![\w$])${name}\s*[=:]\s*(["'\x60])script\1`, "i").test(text);
    },
  },
  { id: "obfuscator-identifier", severity: "fail", pattern: /\b_0x[0-9a-f]{4,}\b/gi },
  { id: "hex-escape-run", severity: "fail", pattern: /(?:\\x[0-9a-f]{2}){12,}/gi },
  // Unicode tables (axe-core's emoji and punctuation regexes) carry runs of \u escapes; encoded payloads are far longer.
  { id: "unicode-escape-run", severity: "fail", pattern: /(?:\\u[0-9a-f]{4}){48,}/gi },
  { id: "fromcharcode-list", severity: "fail", pattern: new RegExp(String.raw`fromCharCode\s*\(\s*${NUM}(?:\s*,\s*${NUM}){9,}`, "gi") },
  { id: "eval-decoded", severity: "fail", pattern: /\b(?:eval|Function)\s*\(\s*(?:atob|unescape|decodeURIComponent)\s*\(/g },
  { id: "remote-code", severity: "fail", pattern: /\bimport\s*\(\s*(["'`])(?:https?:)?\/\//g, on: "js" },
  { id: "remote-code", severity: "fail", pattern: /\bimportScripts\s*\(\s*(["'`])(?:https?:)?\/\//g, on: "js" },
  { id: "remote-code", severity: "fail", pattern: /<script\b[^>]*\bsrc\s*=\s*["']?(?:https?:)?\/\//gi, on: "html" },
  // The core-js fallback that patches/axe-core@4.14.0.patch removes: its return means the patch was not applied.
  { id: "axe-unpatched", severity: "fail", pattern: /NullProtoObject/g, only: "axe-audit.js" },

  // `eval()` and `new Function()` with nothing inside are prose (devkit's CSP advice), not calls.
  { id: "eval", severity: "count", pattern: /(?<![\w$.])eval\s*\((?!\s*\))/g, on: "js" },
  { id: "new-function", severity: "count", pattern: /\bnew\s+Function\s*\((?!\s*\))/g, on: "js" },
  { id: "function-string", severity: "count", pattern: /(?<!new\s+)(?<![\w$.])Function\s*\(\s*["'`]/g, on: "js" },
  // `const F = Function`, then `new F(…)`: the same dynamic code under another name.
  { id: "function-alias", severity: "count", pattern: /\b(?:const|let|var)\s+[\w$]+\s*=\s*Function\s*[;,\n]/g, on: "js" },
  { id: "string-timer", severity: "count", pattern: /(?<![\w$.])set(?:Timeout|Interval)\s*\(\s*["'`]/g, on: "js" },

  { id: "atob", severity: "report", pattern: /(?<![\w$.])atob\s*\(/g, on: "js" },
];

/** Built files that are ours, not libraries: they must stay readable. */
const OWN_ENTRY = "background.js";
const MAX_AVERAGE_LINE = 200;

function lineAndColumn(text: string, index: number): { line: number; column: number } {
  let line = 1;
  let start = 0;
  for (let i = text.indexOf("\n"); i !== -1 && i < index; i = text.indexOf("\n", i + 1)) {
    line++;
    start = i + 1;
  }
  return { line, column: index - start + 1 };
}

function contextAt(text: string, index: number, length: number): string {
  const from = Math.max(0, index - 60);
  const to = Math.min(text.length, index + Math.min(length, 120) + 60);
  return `${from > 0 ? "…" : ""}${text.slice(from, to).replace(/\s+/g, " ").trim()}${to < text.length ? "…" : ""}`;
}

/** Every finding of the rules in one built file. `file` is its path, used for the file-specific rules and in the output. */
export function scanSource(file: string, text: string): Finding[] {
  const kind = extname(file).toLowerCase() === ".html" ? "html" : "js";
  const name = basename(file);
  const findings: Finding[] = [];
  for (const rule of RULES) {
    if (rule.on && rule.on !== kind) continue;
    if (rule.only && rule.only !== name) continue;
    const pattern = new RegExp(rule.pattern.source, rule.pattern.flags);
    for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
      if (m[0].length === 0) pattern.lastIndex++;
      if (rule.where && !rule.where(text, m.index, m)) continue;
      findings.push({
        rule: rule.id,
        severity: rule.severity,
        file,
        ...lineAndColumn(text, m.index),
        context: contextAt(text, m.index, m[0].length),
      });
    }
  }
  if (name === OWN_ENTRY && kind === "js") {
    const lines = text.split("\n");
    const average = text.length / Math.max(1, lines.length);
    if (average > MAX_AVERAGE_LINE)
      findings.push({
        rule: "minified",
        severity: "fail",
        file,
        line: 1,
        column: 1,
        context: `average line length ${Math.round(average)} > ${MAX_AVERAGE_LINE}: the build is minified`,
      });
  }
  return findings;
}

export interface Allowance {
  max: number;
  why: string;
}

export interface Verdict {
  failures: Finding[];
  /** Count rules above their maximum, and below it (a warning: lower the maximum). */
  over: { rule: string; count: number; max: number }[];
  under: { rule: string; count: number; max: number }[];
  counts: Record<string, number>;
}

/** Applies the allowlist to every finding of a build. */
export function judge(findings: Finding[], allow: Record<string, Allowance>): Verdict {
  const counts: Record<string, number> = {};
  for (const f of findings) if (f.severity !== "fail") counts[f.rule] = (counts[f.rule] ?? 0) + 1;
  const countRules = new Set(RULES.filter((r) => r.severity === "count").map((r) => r.id));
  const over: Verdict["over"] = [];
  const under: Verdict["under"] = [];
  for (const rule of countRules) {
    const count = counts[rule] ?? 0;
    const max = allow[rule]?.max ?? 0;
    if (count > max) over.push({ rule, count, max });
    else if (count < max) under.push({ rule, count, max });
  }
  return { failures: findings.filter((f) => f.severity === "fail"), over, under, counts };
}

function builtFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.(js|html)$/i.test(e.name))
    .map((e) => join(e.parentPath, e.name))
    .sort();
}

if (import.meta.main) {
  const dir = process.argv[2] ?? ".output/chrome-mv3";
  const allowFile = new URL("./scan-build.allow.json", import.meta.url);
  const allow = JSON.parse(readFileSync(allowFile, "utf8")) as Record<string, Allowance>;
  let files: string[];
  try {
    files = builtFiles(dir);
  } catch {
    console.error(`scan-build: ${dir} not found. Run \`pnpm build\` first.`);
    process.exit(1);
  }
  if (!files.length) {
    console.error(`scan-build: no .js or .html file in ${dir}.`);
    process.exit(1);
  }
  const shown = (file: string) => (relative(process.cwd(), file).startsWith("..") ? file : relative(process.cwd(), file));
  const findings = files.flatMap((file) => scanSource(shown(file), readFileSync(file, "utf8")));
  const verdict = judge(findings, allow);
  const print = (f: Finding) => console.log(`  ${f.file}:${f.line}:${f.column}  ${f.context}`);

  for (const f of verdict.failures) {
    console.log(`FAIL ${f.rule}`);
    print(f);
  }
  for (const { rule, count, max } of verdict.over) {
    console.log(`FAIL ${rule}: ${count} occurrences, ${max} allowed in scripts/scan-build.allow.json`);
    for (const f of findings.filter((x) => x.rule === rule)) print(f);
  }
  for (const { rule, count, max } of verdict.under)
    console.log(`WARN ${rule}: ${count} occurrences, ${max} allowed: lower the maximum in scripts/scan-build.allow.json`);
  for (const rule of Object.keys(verdict.counts).filter((r) => RULES.some((x) => x.id === r && x.severity === "report")))
    console.log(`INFO ${rule}: ${verdict.counts[rule]} occurrences (reported only)`);
  if (process.env.SCAN_BUILD_VERBOSE)
    for (const f of findings.filter((x) => x.severity !== "fail")) {
      console.log(`${f.severity.toUpperCase()} ${f.rule}`);
      print(f);
    }

  const failed = verdict.failures.length + verdict.over.length;
  console.log(
    `scan-build: ${files.length} files, ${failed ? `${failed} problem${failed === 1 ? "" : "s"}` : "no problem"}` +
      ` (${Object.entries(verdict.counts)
        .map(([r, n]) => `${r} ${n}`)
        .join(", ")})`,
  );
  if (failed) process.exit(1);
}
