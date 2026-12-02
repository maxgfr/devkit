// Reading what a model answered: the code block it was asked to write.

interface Fence {
  info: string;
  body: string;
}

/** Fenced code blocks (``` or ~~~, three or more) in order; an unclosed last block runs to the end. */
function fences(text: string): Fence[] {
  const out: Fence[] = [];
  const lines = text.split("\n");
  let open: { marker: string; info: string; body: string[]; indent: number } | null = null;
  for (const raw of lines) {
    const line = raw.replace(/\r$/, "");
    if (!open) {
      const m = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
      if (!m) continue;
      const info = m[3]!.trim();
      // A backtick fence's info string cannot hold a backtick (CommonMark).
      if (m[2]![0] === "`" && info.includes("`")) continue;
      open = { marker: m[2]!, info, body: [], indent: m[1]!.length };
    } else {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1]![0] === open.marker[0] && close[1]!.length >= open.marker.length) {
        out.push({ info: open.info, body: open.body.join("\n") });
        open = null;
      } else {
        // Content lines lose up to the opening fence's indentation.
        let strip = 0;
        while (strip < open.indent && line[strip] === " ") strip++;
        open.body.push(line.slice(strip));
      }
    }
  }
  if (open) out.push({ info: open.info, body: open.body.join("\n") });
  return out;
}

/**
 * The first fenced code block whose language (the info string's first word, case-insensitive)
 * is one of `langs`; with `"*"` in `langs`, the first fenced block of any language when none
 * matches. Null when there is none.
 */
export function extractFence(text: string, langs: string[]): string | null {
  const blocks = fences(text);
  const wanted = new Set(langs.map((l) => l.toLowerCase()).filter((l) => l !== "*"));
  const match = blocks.find((b) => wanted.has((b.info.split(/\s+/)[0] ?? "").toLowerCase()));
  if (match) return match.body;
  if (langs.includes("*") && blocks.length) return blocks[0]!.body;
  return null;
}
