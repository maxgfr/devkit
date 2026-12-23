export type DiffLine = { kind: "same" | "add" | "del"; text: string; a?: number; b?: number };

/** Line diff by longest common subsequence: fine up to a few thousand lines between the first and the last change. */
export function diffLines(a: string, b: string): DiffLine[] {
  const from = a.split("\n");
  const to = b.split("\n");
  // Lines equal at both ends cost nothing: two versions of a large file mostly differ in the middle.
  let head = 0;
  while (head < from.length && head < to.length && from[head] === to[head]) head++;
  let tail = 0;
  while (tail < Math.min(from.length, to.length) - head && from[from.length - 1 - tail] === to[to.length - 1 - tail]) tail++;
  const x = from.slice(head, from.length - tail);
  const y = to.slice(head, to.length - tail);
  const n = x.length;
  const m = y.length;
  if (n * m > 25_000_000) throw new Error("Texts too large to diff here");
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) dp[i]![j] = x[i] === y[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: DiffLine[] = [];
  for (let k = 0; k < head; k++) out.push({ kind: "same", text: from[k]!, a: k + 1, b: k + 1 });
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) out.push({ kind: "same", text: x[i]!, a: head + ++i, b: head + ++j });
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) out.push({ kind: "del", text: x[i]!, a: head + ++i });
    else out.push({ kind: "add", text: y[j]!, b: head + ++j });
  }
  while (i < n) out.push({ kind: "del", text: x[i]!, a: head + ++i });
  while (j < m) out.push({ kind: "add", text: y[j]!, b: head + ++j });
  for (let k = tail; k > 0; k--)
    out.push({ kind: "same", text: from[from.length - k]!, a: from.length - k + 1, b: to.length - k + 1 });
  return out;
}
