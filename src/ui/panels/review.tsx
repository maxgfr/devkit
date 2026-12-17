import { useEffect, useMemo, useRef, useState } from "react";
import { browser } from "wxt/browser";
import type { ReviewSnapshot } from "../../lib/review";
import { batches, instruction, parseFindings, type tasks, type Finding } from "../../lib/ai/review";
import { streamAnswer } from "../../lib/ai/run";
import { contextBudget } from "../../lib/ai/context";
import { estimateCost, formatUsd } from "../../lib/ai/catalog";
import { useModel, modelLabel } from "../ai-chat";
import { Button, CopyButton, Section, Empty, Notice } from "../components";
import { useNav } from "../nav";
import { usePage } from "../page";
import { useAsync } from "../hooks";
import type { PanelProps } from "./index";

export default function Review({ params }: PanelProps) {
  const { tabId, url } = usePage();
  return (
    <ReviewPanel
      key={JSON.stringify([params, tabId, url.split("#")[0]])}
      tab={tabId}
      params={params?.tab === String(tabId) ? params : undefined}
    />
  );
}
function ReviewPanel({ tab, params }: PanelProps & { tab?: number }) {
  const nav = useNav();
  const { settings, capabilities } = useModel();
  const [mode, setMode] = useState<keyof typeof tasks>(
    params?.mode === "guided" ? "guided" : params?.mode === "explain" ? "explain" : "review",
  );
  const [file, setFile] = useState(params?.file ?? "");
  const [block, setBlock] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [findings, setFindings] = useState<Finding[]>([]);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const read = async () =>
    tab === undefined
      ? undefined
      : ((await browser.tabs.sendMessage(tab, { type: "devkit:review-read" }).catch(() => undefined)) as ReviewSnapshot | undefined);
  const state = useAsync(read, [tab]);
  const snapshot = state.data;
  const selected = useMemo(
    () =>
      snapshot?.files
        .filter((f) => !file || f.path === file)
        .map((f) => ({ ...f, hunks: f.hunks.filter((_, i) => !block || i === Number(block)) })) ?? [],
    [snapshot, file, block],
  );
  const budget = Math.min(48000, contextBudget(capabilities?.contextWindow, capabilities?.maxOutput) / 2);
  const chunks = useMemo(() => batches(selected, budget), [selected, budget]);
  const tokens = Math.ceil(chunks.reduce((sum, c) => sum + c.text.length, 0) / 4);
  const cost = formatUsd(estimateCost(capabilities?.cost, tokens, 1500 * chunks.length));
  const clear = () => {
    setStatus("");
    setFindings([]);
  };
  async function run() {
    if (!settings || !capabilities || !snapshot) return;
    clear();
    setBusy(true);
    const controller = new AbortController();
    abort.current = controller;
    let invalid = 0,
      count = 0;
    try {
      const fresh = await read();
      if (!fresh || fresh.key !== snapshot.key || selected.some((f) => !fresh.files.some((v) => v.path === f.path)))
        throw Error("The changes or filters have changed. Refresh before sending.");
      for (const [i, chunk] of chunks.entries()) {
        controller.signal.throwIfAborted();
        setStatus(`Analyzing part ${i + 1} of ${chunks.length}…`);
        let answer = "";
        const result = await streamAnswer(
          settings,
          instruction(mode),
          [{ role: "user", content: chunk.text }],
          { capabilities, signal: controller.signal, webSearch: false },
          {
            onText: (delta) => {
              answer += delta;
            },
          },
        );
        controller.signal.throwIfAborted();
        if (result.error) throw Error(result.error);
        try {
          const parsed = parseFindings(answer, chunk);
          count += parsed.results.length;
          invalid += parsed.invalid;
          setFindings((old) => [...old, ...parsed.results]);
        } catch {
          throw Error("The model returned an unreadable or incomplete answer. Try a smaller selection.");
        }
      }
      setStatus(`${count} observations in the selected lines.${invalid ? " Discarded " + invalid + " invalid references." : ""}`);
    } catch (e) {
      setStatus(controller.signal.aborted ? "Stopped. Results may be partial." : "Incomplete review. " + String(e));
    } finally {
      setBusy(false);
    }
  }
  const files = snapshot?.files ?? [];
  const jump = (path: string, line?: string) =>
    tab !== undefined &&
    browser.tabs.sendMessage(tab, { type: "devkit:review-jump", key: snapshot?.key, file: path, line }).then(
      (ok) => {
        if (!ok) setStatus("Refresh the diff to navigate.");
      },
      () => setStatus("Refresh the diff to navigate."),
    );
  return (
    <>
      <Section
        title="Code review"
        actions={
          <Button
            disabled={busy}
            onClick={() => {
              clear();
              setFile("");
              setBlock("");
              void state.run();
            }}
          >
            Refresh
          </Button>
        }
      >
        {!files.length ? (
          <Empty>
            Open the changes of a pull or merge request on GitHub, GitLab, Codeberg, Forgejo or Gitea. Show files, then refresh.
          </Empty>
        ) : (
          <>
            <p className="small muted">Only files currently loaded and visible. Use Guided review on the page to navigate without AI.</p>
            {snapshot?.unloaded ? (
              <Notice kind="warn">
                {snapshot.unloaded} files have not loaded. Scroll through the changes and refresh to include them.
              </Notice>
            ) : null}
            <select
              aria-label="Review mode"
              disabled={busy}
              value={mode}
              onChange={(e) => {
                clear();
                setMode(e.target.value as keyof typeof tasks);
              }}
            >
              <option value="review">AI review</option>
              <option value="explain">Explain changes</option>
              <option value="guided">Guided AI review</option>
            </select>
            <select
              aria-label="File"
              disabled={busy}
              value={file}
              onChange={(e) => {
                clear();
                setBlock("");
                setFile(e.target.value);
              }}
            >
              <option value="">All visible files ({files.length})</option>
              {files.map((f) => (
                <option key={f.path} value={f.path}>
                  {f.path}
                </option>
              ))}
            </select>
            {file ? (
              <select
                aria-label="Change block"
                disabled={busy}
                value={block}
                onChange={(e) => {
                  clear();
                  setBlock(e.target.value);
                }}
              >
                <option value="">All blocks</option>
                {files
                  .find((f) => f.path === file)
                  ?.hunks.map((h, i) => (
                    <option key={h.lines[0]!.id} value={i}>
                      {h.lines[0]!.id} … {h.lines.at(-1)!.id}
                    </option>
                  ))}
              </select>
            ) : null}
            <details>
              <summary>
                Preview · {selected.length} files · {chunks.length} requests
              </summary>
              {chunks.map((c) => (
                <pre style={{ maxHeight: 260, overflow: "auto" }} key={c.text.slice(0, 120)}>
                  {c.text}
                </pre>
              ))}
            </details>
            {selected.some((f) => f.partial) ? (
              <Notice kind="warn">Some changes are unavailable or truncated. Only the preview will be analyzed.</Notice>
            ) : null}
            {settings ? (
              <>
                <p className="small">
                  Send these paths and lines to {modelLabel(settings)}. Check the preview for sensitive data. Detected secrets are masked.
                </p>
                <span className="muted small">
                  ≈{tokens} input tokens · {cost} estimated with 1,500 output tokens per request
                </span>
                {busy ? (
                  <Button onClick={() => abort.current?.abort()}>Stop</Button>
                ) : (
                  <Button variant="primary" disabled={!chunks.length || !capabilities} onClick={run}>
                    Send for analysis
                  </Button>
                )}
              </>
            ) : (
              <Button onClick={() => nav?.({ panel: "ai-settings" })}>Configure a local model or provider</Button>
            )}
            {status ? <p role="status">{status}</p> : null}
          </>
        )}
      </Section>
      {findings.map((f) => {
        const path = selected[f.file]!.path;
        return (
          <Section
            key={[path, f.line, f.title].join(":")}
            title={f.title}
            actions={<CopyButton text={`**${f.priority} · ${f.title}** (${path}:${f.line})\n\n${f.detail}`} />}
          >
            <span className="pill">{f.priority}</span>{" "}
            <Button size="small" onClick={() => jump(path, f.line)}>
              {path} · {f.line}
            </Button>
            <p>{f.detail}</p>
          </Section>
        );
      })}
    </>
  );
}
