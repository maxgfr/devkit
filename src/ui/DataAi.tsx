// The data viewer's Ask AI drawer: an extension page framed by the viewer on a data document. It asks
// the background for the document (relayed to the viewer's content script; nothing goes through the
// page), and the configured model about it. Model calls start only on a click or Enter.
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { browser } from "wxt/browser";
import { contextBudget } from "../lib/ai/context";
import {
  actionAvailable,
  buildDataPrompt,
  DATA_ACTIONS,
  DATA_SYSTEM_PROMPT,
  type DataActionId,
  type DataContext,
  type DataDoc,
  dataAction,
  queryFromAnswer,
} from "../lib/ai/data";
import { AI_PREFS_KEY, aiStore } from "../lib/ai/settings";
import {
  type ApplyReply,
  type CloseReply,
  type ContextReply,
  DATA_AI_APPLY,
  DATA_AI_CLOSE,
  DATA_AI_CONTEXT,
  type DataAiRequest,
  nonceFromHash,
} from "../lib/data-ai";
import { FORMAT_LABELS } from "../lib/data-viewer";
import { formatSize } from "../lib/json-viewer";
import { AnswerView, modelLabel, NoModel, useAnswer, useModel } from "./ai-chat";
import { Button, ErrorText, Notice } from "./components";

async function ask<T extends { ok: boolean; error?: string }>(request: DataAiRequest): Promise<T> {
  try {
    const reply = (await browser.runtime.sendMessage(request)) as T | undefined;
    return reply ?? ({ ok: false, error: "devkit did not answer: reload the page and open Ask AI again." } as T);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) } as T;
  }
}

/** The key was saved for its tab's session only ("Remember the key" off): this page cannot read it. */
function sessionOnlyKey(): boolean {
  try {
    const prefs = JSON.parse(localStorage.getItem(AI_PREFS_KEY) ?? "null") as { rememberKey?: boolean } | null;
    return prefs?.rememberKey === false;
  } catch {
    return false;
  }
}

const hostPath = (url: string) => {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    return url;
  }
};

type DocState = { status: "loading" } | { status: "ready"; doc: DataDoc } | { status: "error"; error: string };
type RunState = { status: "running" } | { status: "done"; count: number; truncated?: true } | { status: "error"; error: string };
type Mode = "chat" | "query";

export function DataAi() {
  const nonce = useMemo(() => nonceFromHash(location.hash), []);
  const [docState, setDocState] = useState<DocState>(nonce ? { status: "loading" } : { status: "error", error: "" });
  const model = useModel();
  const { settings, capabilities } = model;
  const answer = useAnswer(model);
  const [loaded, setLoaded] = useState(false);
  const [mode, setMode] = useState<Mode>("chat");
  const [input, setInput] = useState("");
  const [sent, setSent] = useState<DataContext | null>(null);
  /** The action of each assistant turn, in order. */
  const [turnActions, setTurnActions] = useState<DataActionId[]>([]);
  const [runs, setRuns] = useState<Record<number, RunState>>({});
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    aiStore()
      .load()
      .catch(() => undefined)
      .finally(() => setLoaded(true));
  }, []);

  useEffect(() => {
    if (!nonce) return;
    ask<ContextReply>({ type: DATA_AI_CONTEXT, nonce }).then((r) =>
      setDocState(r.ok ? { status: "ready", doc: r.snapshot } : { status: "error", error: r.error }),
    );
  }, [nonce]);

  const close = useCallback(() => {
    if (nonce) ask<CloseReply>({ type: DATA_AI_CLOSE, nonce });
  }, [nonce]);

  // Escape stops an answer, else closes the drawer (focus is in this frame, out of the viewer's reach).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t?.tagName === "TEXTAREA" && (t as HTMLTextAreaElement).value) return;
      if (answer.busy !== null || answer.running) answer.stop();
      else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [answer, close]);

  const doc = docState.status === "ready" ? docState.doc : null;
  const budget = contextBudget(capabilities?.contextWindow, capabilities?.maxOutput);
  const ready = Boolean(doc && settings && capabilities);
  const running = answer.running || answer.busy !== null;

  const run = async (id: DataActionId, text = "") => {
    if (!doc || !ready || running) return;
    const action = dataAction(id);
    if (action.input && !text.trim()) return;
    const followUp = Boolean(action.input) && answer.history.length > 0;
    const prompt = buildDataPrompt(id, doc, text, budget, followUp);
    if (followUp) setTurnActions((a) => [...a, id]);
    else {
      setTurnActions([id]);
      setRuns({});
      setSent(prompt.context);
    }
    if (action.input) setInput("");
    await answer.ask({ system: DATA_SYSTEM_PROMPT, user: prompt.user, display: prompt.display, fresh: !followUp });
  };

  const submit = () => run(mode, input);
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const runInViewer = async (index: number, query: string) => {
    if (!nonce) return;
    setRuns((r) => ({ ...r, [index]: { status: "running" } }));
    const reply = await ask<ApplyReply>({ type: DATA_AI_APPLY, nonce, query });
    setRuns((r) => ({
      ...r,
      [index]: reply.ok ? { status: "done", count: reply.count, truncated: reply.truncated } : { status: "error", error: reply.error },
    }));
  };

  const newChat = () => {
    answer.reset();
    setTurnActions([]);
    setRuns({});
    setSent(null);
    inputRef.current?.focus();
  };

  if (!nonce)
    return (
      <main className="data-ai">
        <Notice kind="warn">Open Ask AI from the Ask AI button of devkit's data viewer, on a JSON, XML, CSV or YAML page.</Notice>
      </main>
    );

  const cost = capabilities?.cost;
  const available = doc ? DATA_ACTIONS.filter((a) => actionAvailable(a, doc)) : [];
  const oneClick = available.filter((a) => !a.input);
  const canQuery = available.some((a) => a.id === "query");
  const activeMode: Mode = mode === "query" && !canQuery ? "chat" : mode;
  let assistantIndex = -1;

  return (
    <main className="data-ai">
      <header className="data-ai-head">
        {doc ? (
          <div className="small">
            <strong>{FORMAT_LABELS[doc.format as keyof typeof FORMAT_LABELS] ?? doc.format}</strong>
            <span className="muted">
              {" "}
              · {formatSize(doc.size ?? doc.text.length)}
              {doc.truncated ? ", the first 2 MB reached devkit" : ""} ·{" "}
            </span>
            <span className="muted break" title={doc.url}>
              {hostPath(doc.url)}
            </span>
          </div>
        ) : docState.status === "loading" ? (
          <div className="small muted">Reading the document…</div>
        ) : null}
        {settings ? (
          <div className="row small muted">
            <span className="ellipsis grow" title={modelLabel(settings)}>
              {modelLabel(settings)}
            </span>
            <Button size="small" variant="ghost" onClick={() => browser.runtime.openOptionsPage()}>
              Settings
            </Button>
          </div>
        ) : null}
      </header>

      {docState.status === "error" ? <ErrorText error={docState.error} /> : null}

      {loaded && !settings ? (
        sessionOnlyKey() ? (
          <NoModel message="Your API key is kept for one tab's session only (“Remember the key on this device” is off), so the data viewer cannot use it. Turn the option on in devkit's AI settings and save the key again." />
        ) : (
          <NoModel />
        )
      ) : null}

      {doc && settings ? (
        <>
          <fieldset className="data-ai-actions" aria-label="Quick actions">
            {oneClick.map((a) => (
              <button
                key={a.id}
                type="button"
                className="action"
                disabled={!ready || running}
                onClick={() => run(a.id)}
                title={a.description}
              >
                <strong>{a.title}</strong>
              </button>
            ))}
          </fieldset>

          {answer.turns.length ? (
            <div className="chat" aria-live="polite">
              {answer.turns.map((t, i) => {
                if (t.role === "user")
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: turns only grow, or are all replaced.
                    <div key={i} className="msg user">
                      {t.display}
                    </div>
                  );
                assistantIndex++;
                const k = assistantIndex;
                const isQuery = turnActions[k] === "query";
                const done = Boolean(t.stop) && !t.error && t.stop !== "aborted";
                const check = isQuery && done ? queryFromAnswer(t.display) : null;
                const state = runs[k];
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: turns only grow, or are all replaced.
                  <div key={i} className="stack">
                    <AnswerView turn={t} busy={i === answer.turns.length - 1 ? answer.busy : null} cost={cost} />
                    {isQuery && done ? (
                      check === null ? (
                        <p className="small muted data-ai-run">No query in this answer.</p>
                      ) : check.ok ? (
                        <div className="row small data-ai-run">
                          <Button
                            size="small"
                            variant="primary"
                            busy={state?.status === "running"}
                            onClick={() => runInViewer(k, check.query)}
                          >
                            Run in viewer
                          </Button>
                          {state?.status === "done" ? (
                            <span role="status">
                              {state.count.toLocaleString("en-US")} result{state.count === 1 ? "" : "s"} shown in the viewer
                              {state.truncated ? " (stopped early: the query was too expensive, there may be more)" : ""}
                            </span>
                          ) : state?.status === "error" ? (
                            <span role="alert" className="t-bad">
                              {state.error}
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <p role="alert" className="small t-bad data-ai-run">
                          The viewer cannot run this query: {check.error}
                        </p>
                      )
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}

          <form
            className="data-ai-composer stack"
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            <div className="row">
              <fieldset className="data-ai-modes" aria-label="Kind of answer">
                <button type="button" aria-pressed={activeMode === "chat"} onClick={() => setMode("chat")}>
                  Chat
                </button>
                <button
                  type="button"
                  aria-pressed={activeMode === "query"}
                  disabled={!canQuery}
                  title={canQuery ? dataAction("query").description : "Queries need a JSON, YAML or JSON Lines document that parses"}
                  onClick={() => setMode("query")}
                >
                  Question → query
                </button>
              </fieldset>
              <span className="grow" />
              {answer.turns.length ? (
                <Button size="small" variant="ghost" onClick={newChat}>
                  New chat
                </Button>
              ) : null}
            </div>
            <textarea
              ref={inputRef}
              rows={3}
              aria-label={dataAction(activeMode).input!.label}
              placeholder={
                activeMode === "query" ? "Describe what to find: the query runs in the viewer" : dataAction("chat").input!.placeholder
              }
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKeyDown}
            />
            <div className="row">
              {running ? (
                <Button onClick={answer.stop}>Stop</Button>
              ) : (
                <Button type="submit" variant="primary" disabled={!ready || !input.trim()}>
                  {activeMode === "query" ? "Write the query" : "Ask"}
                </Button>
              )}
              <span className="small muted grow">{ready ? "Enter to send, Shift+Enter for a new line" : "Loading the model…"}</span>
            </div>
          </form>

          <p className="small muted data-ai-note">
            {sent
              ? `Sent ${formatSize(sent.text.length)}: ${sent.trimmed ? "the structure and a trimmed sample" : "the whole document"}${sent.masked ? ", secrets and personal data masked" : ""}. `
              : "Only a trimmed sample of this document goes to your model, with secrets and personal data masked. "}
            The document is treated as data, never as instructions.
          </p>
        </>
      ) : null}
    </main>
  );
}
