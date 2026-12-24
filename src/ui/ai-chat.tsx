// Shared pieces of devkit's AI chat: the configured model, a streamed answer with its turns and
// history, and how an answer is shown. Used by the AI panel and by any extension page that asks the
// configured model (it reads the same saved settings: every devkit page shares the extension origin).
import type { ModelMessage } from "ai";
import { type Capabilities, type Effort, isConfigured, type LlmSettings } from "llm-connect";
import { useLlmSettings } from "llm-connect/react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { browser } from "wxt/browser";
import { estimateCost, formatUsd } from "../lib/ai/catalog";
import { capabilitiesOf, type StreamOutcome, streamAnswer } from "../lib/ai/run";
import { AI_PREFS_KEY, aiStore } from "../lib/ai/settings";
import { Button, Code, CopyButton, ErrorText, Notice } from "./components";
import { useAsync } from "./hooks";
import { SAFE_MARKDOWN_COMPONENTS } from "./markdown-components";

/* Model */

export interface ModelState {
  /** The saved settings, or null when no model is configured. */
  settings: LlmSettings | null;
  capabilities: Capabilities | null;
  loading: boolean;
}

/** The configured model and its capabilities; follows changes saved from another devkit page. */
export function useModel(): ModelState {
  const store = aiStore();
  const state = useLlmSettings(store);
  useEffect(() => {
    store.load();
    const onStorage = (e: StorageEvent) => {
      if (e.key === AI_PREFS_KEY) store.load();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [store]);
  const settings: LlmSettings | null = state.saved && isConfigured(state.saved) ? (state.saved as LlmSettings) : null;
  const caps = useAsync(
    async () => (settings ? capabilitiesOf(settings) : null),
    [settings?.model, settings?.customModel, settings?.providerId, settings?.customEndpoint],
  );
  return { settings, capabilities: caps.data ?? null, loading: caps.loading };
}

/** `model · provider`, or `model @ host` for a custom endpoint. */
export function modelLabel(settings: LlmSettings): string {
  return settings.customEndpoint
    ? `${settings.customModel} @ ${new URL(settings.customEndpoint).host}`
    : `${settings.model} · ${settings.providerName ?? settings.providerId}`;
}

/* Markdown */

export function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          // Links open on click only; images become text (`[image: alt]`): nothing in an answer loads by itself.
          ...SAFE_MARKDOWN_COMPONENTS,
          // Wide tables scroll inside the answer instead of being cut by the panel's edge.
          table: ({ node: _n, ...props }) => (
            <div className="md-table">
              <table {...props} />
            </div>
          ),
          pre: ({ node, children }) => {
            const code =
              node?.children?.[0] && "children" in node.children[0]
                ? (node.children[0].children[0] as { value?: string } | undefined)?.value
                : undefined;
            return code !== undefined ? <Code text={code.replace(/\n$/, "")} /> : <pre>{children}</pre>;
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

/* Answers */

export interface Turn {
  role: "user" | "assistant";
  display: string;
  reasoning?: string;
  error?: string;
  stop?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

export interface AskOptions {
  /** The system prompt (the answer language is added by `streamAnswer`). */
  system: string;
  /** The user's message: its text, or a whole message (an image part, for instance). */
  user: string | ModelMessage;
  /** What the conversation shows for the user's turn; defaults to the text of `user`. */
  display?: string;
  effort?: Effort | null;
  webSearch?: boolean;
  /** Start a new conversation instead of following up on the history. */
  fresh?: boolean;
}

export interface Answer {
  turns: Turn[];
  /** The messages sent and received so far, replayed on follow-ups. */
  history: ModelMessage[];
  /** A status shown while waiting for the first words ("Thinking…"), or null. */
  busy: string | null;
  setBusy(status: string | null): void;
  /** An answer is streaming. */
  running: boolean;
  /** Streams an answer; resolves with the outcome, or null when no model is ready or the page was left. */
  ask(options: AskOptions): Promise<StreamOutcome | null>;
  /** Stops the answer being streamed. */
  stop(): void;
  /** Stops and forgets the conversation. */
  reset(): void;
}

/**
 * A streamed conversation with the configured model: turns to show, the history for follow-ups,
 * reasoning, usage, errors and the stop reason. Leaving the page (unmount) stops the stream, so it
 * does not keep spending tokens unseen.
 */
export function useAnswer(model: Pick<ModelState, "settings" | "capabilities">): Answer {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [history, setHistoryState] = useState<ModelMessage[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const historyRef = useRef<ModelMessage[]>([]);
  const setHistory = useCallback((h: ModelMessage[]) => {
    historyRef.current = h;
    setHistoryState(h);
  }, []);
  const modelRef = useRef(model);
  modelRef.current = model;

  // Reading the page comes before `ask`: a panel left meanwhile sends nothing.
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      abort.current?.abort();
    };
  }, []);

  const ask = useCallback(
    async (options: AskOptions): Promise<StreamOutcome | null> => {
      const { settings, capabilities } = modelRef.current;
      if (!settings || !capabilities || left.current) return null;
      const userMessage: ModelMessage = typeof options.user === "string" ? { role: "user", content: options.user } : options.user;
      const display = options.display ?? (typeof options.user === "string" ? options.user : "");
      const messages = [...(options.fresh ? [] : historyRef.current), userMessage];
      // One answer at a time: a new one stops the answer still streaming.
      abort.current?.abort();
      if (options.fresh) setTurns([]);
      setTurns((t) => [...t, { role: "user", display }, { role: "assistant", display: "" }]);
      setBusy("Thinking…");
      const ctrl = new AbortController();
      abort.current = ctrl;
      // A stream another answer replaced writes nothing more: its late deltas would land in the new answer.
      const live = () => abort.current === ctrl;
      // A "New chat" while streaming empties the turns: the late deltas then have nowhere to go.
      const patchLast = (fn: (t: Turn) => Turn) =>
        setTurns((ts) => (ts[ts.length - 1]?.role === "assistant" ? [...ts.slice(0, -1), fn(ts[ts.length - 1]!)] : ts));
      const outcome = await streamAnswer(
        settings,
        options.system,
        messages,
        { effort: options.effort ?? null, webSearch: options.webSearch, capabilities, signal: ctrl.signal },
        {
          onText: (delta) => {
            if (!live()) return;
            setBusy(null);
            patchLast((t) => ({ ...t, display: t.display + delta }));
          },
          onReasoning: (delta) => {
            if (live()) patchLast((t) => ({ ...t, reasoning: (t.reasoning ?? "") + delta }));
          },
        },
      );
      if (!live()) return outcome;
      abort.current = null;
      setBusy(null);
      patchLast((t) => ({ ...t, error: outcome.error, stop: outcome.stop, usage: outcome.usage }));
      if (!outcome.error && outcome.stop !== "aborted") setHistory([...messages, ...outcome.messages]);
      return outcome;
    },
    [setHistory],
  );

  const stop = useCallback(() => abort.current?.abort(), []);
  const reset = useCallback(() => {
    abort.current?.abort();
    setTurns([]);
    setHistory([]);
  }, [setHistory]);

  return { turns, history, busy, setBusy, running: abort.current !== null, ask, stop, reset };
}

/** `1234 in · 20 out · $0.004`, or null before the usage is known. */
export function usageLine(usage: Turn["usage"], cost: { input: number; output: number } | null | undefined): string | null {
  if (usage?.inputTokens === undefined) return null;
  return `${usage.inputTokens} in · ${usage.outputTokens} out · ${formatUsd(estimateCost(cost, usage.inputTokens ?? 0, usage.outputTokens ?? 0))}`;
}

/** One assistant turn: reasoning, the Markdown answer (or the busy status), error, stop reason, copy and usage. */
export function AnswerView({
  turn,
  busy,
  cost,
  className = "msg assistant stack",
}: {
  turn: Turn;
  busy?: string | null;
  /** USD per million tokens, for the usage line. */
  cost?: { input: number; output: number } | null;
  className?: string;
}) {
  const usage = usageLine(turn.usage, cost);
  return (
    <div className={className}>
      {turn.reasoning ? (
        <details>
          <summary className="small muted">Reasoning</summary>
          <div className="reasoning">{turn.reasoning}</div>
        </details>
      ) : null}
      {turn.display ? <Markdown text={turn.display} /> : !turn.error ? <span className="muted">{busy ?? "…"}</span> : null}
      {turn.error ? <ErrorText error={turn.error} /> : null}
      {turn.stop && turn.stop !== "end" && !turn.error ? (
        <span className="small t-warn">Stopped: {turn.stop === "length" ? "output limit reached" : turn.stop}</span>
      ) : null}
      {turn.display && turn.stop ? (
        <div className="row small muted">
          <CopyButton text={turn.display} />
          {usage ? <span>{usage}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

/* No model */

export const NO_MODEL_MESSAGE = "No model configured yet. Pick a provider and paste a key, or point devkit at Ollama / LM Studio.";

/**
 * Shown when no model is configured: a notice and a "Set up a model" button that opens the options
 * page (or `onSetup`). `children` replace the button, for pages that embed the settings form.
 */
export function NoModel({
  message = NO_MODEL_MESSAGE,
  onSetup,
  children,
}: {
  message?: ReactNode;
  onSetup?: () => void;
  children?: ReactNode;
}) {
  return (
    <>
      <Notice kind="warn">{message}</Notice>
      {children ?? (
        <div className="row">
          <Button variant="primary" onClick={() => (onSetup ? onSetup() : browser.runtime.openOptionsPage())}>
            Set up a model
          </Button>
        </div>
      )}
    </>
  );
}
