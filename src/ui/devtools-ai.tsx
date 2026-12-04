// "Ask AI" in the DevTools panel: actions and questions about one captured request, streamed from
// the configured model (the panel is an extension page: it reads the same saved AI settings), plus
// two buttons that need no model: copy the response's TypeScript types, save it as a mock.
import { useEffect, useMemo, useRef, useState } from "react";
import { browser } from "wxt/browser";
import { contextBudget } from "../lib/ai/context";
import {
  type GraphqlInfo,
  mockBlockReason,
  mockBodyFromAnswer,
  REQUEST_ACTIONS,
  REQUEST_SYSTEM_PROMPT,
  type RequestAction,
  type RequestActionId,
  type RequestInfo,
  renderRequestContext,
  requestFailed,
  requestMessage,
  requestMock,
  responseTypes,
} from "../lib/ai/request";
import { AI_PREFS_KEY } from "../lib/ai/settings";
import { addMock, MOCKS_KEY, mockLabel } from "../lib/mocks";
import { AnswerView, modelLabel, NoModel, useAnswer, useModel } from "./ai-chat";
import { Button, copyText, Notice, useToast } from "./components";
import type { Entry } from "./DevtoolsPanel";

/** A HAR entry and its response body (undefined while it is read) as the request the model reads. */
export function requestInfoOf(entry: Entry, body: string | null | undefined): RequestInfo {
  return {
    method: entry.request.method,
    url: entry.request.url,
    status: entry.response.status,
    statusText: entry.response.statusText,
    requestHeaders: entry.request.headers,
    responseHeaders: entry.response.headers,
    requestBody: entry.request.postData?.text ?? null,
    responseBody: body,
    mimeType: entry.response.content.mimeType,
    timing: entry.time,
  };
}

/** Settings saved with "Remember the key" off: the key lives in another page's session, out of this panel's reach. */
function keyNotRemembered(): boolean {
  try {
    const prefs = JSON.parse(localStorage.getItem(AI_PREFS_KEY) ?? "null") as { rememberKey?: boolean } | null;
    return prefs?.rememberKey === false;
  } catch {
    return false;
  }
}

async function openSettings() {
  try {
    await browser.runtime.openOptionsPage();
  } catch {
    window.open(browser.runtime.getURL("/options.html"), "_blank");
  }
}

async function saveMock(info: RequestInfo, gql: GraphqlInfo | undefined, body?: string): Promise<string> {
  const mock = requestMock(info, gql, body);
  const stored = await browser.storage.local.get(MOCKS_KEY);
  await browser.storage.local.set({ [MOCKS_KEY]: addMock(stored[MOCKS_KEY], mock) });
  return mockLabel(mock);
}

export function AskAiPane({ info, gql }: { info: RequestInfo; gql?: GraphqlInfo }) {
  const toast = useToast();
  const model = useModel();
  const { settings, capabilities } = model;
  const answer = useAnswer(model);
  const { turns, history, busy } = answer;
  const [input, setInput] = useState("");
  const [lastAction, setLastAction] = useState<RequestActionId | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);
  const reading = info.responseBody === undefined;
  const budget = contextBudget(capabilities?.contextWindow, capabilities?.maxOutput);
  // biome-ignore lint/correctness/useExhaustiveDependencies: info and gql are rebuilt on every render; the types come from the body and the operation
  const types = useMemo(
    () => (reading ? null : responseTypes(info, gql)),
    [reading, info.responseBody, info.url, gql?.operation.index, gql?.operation.name],
  );
  const blocked = mockBlockReason(info, gql);
  const last = turns[turns.length - 1];
  const aiMock = lastAction === "mock" && last?.role === "assistant" && last.stop && !last.error ? mockBodyFromAnswer(last.display) : null;

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on every new delta
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "nearest" });
  }, [turns]);

  const send = async (task: string, display: string, fresh: boolean) => {
    if (!settings || !capabilities) return;
    const withContext = fresh || history.length === 0;
    const user = withContext ? requestMessage(renderRequestContext(info, gql, budget), task) : task;
    await answer.ask({ system: REQUEST_SYSTEM_PROMPT, user, display, fresh });
  };

  const run = (action: RequestAction) => {
    setLastAction(action.id);
    return send(action.prompt(info, gql), action.id === "explain" && requestFailed(info, gql) ? "Explain the error" : action.label, true);
  };

  const ask = () => {
    const q = input.trim();
    // Ctrl+Enter reaches here whatever the buttons show: not while an answer streams nor before the body is read.
    if (!q || busy || answer.running || reading) return;
    setLastAction(null);
    setInput("");
    return send(q, q, false);
  };

  const onSaveMock = async (body?: string) => {
    try {
      const label = await saveMock(info, gql, body);
      toast(`Mock “${label}” saved. Turn mocking on for the tab in devkit's Mocks panel to serve it.`);
    } catch (e) {
      toast(`The mock was not saved: ${e instanceof Error ? e.message : String(e)}`, true);
    }
  };

  const tools = (
    <div className="row">
      <Button
        size="small"
        disabled={!types}
        title={types ? "TypeScript types inferred from the JSON response, no model needed" : "The response is not JSON"}
        onClick={async () => {
          if (types && (await copyText(types))) toast("TypeScript types copied.");
        }}
      >
        Copy TS types
      </Button>
      <Button
        size="small"
        disabled={reading || Boolean(blocked)}
        title={blocked ?? "Adds a mock serving this response to devkit's Mocks panel"}
        onClick={() => onSaveMock()}
      >
        Save as mock
      </Button>
      {aiMock && !blocked ? (
        <Button size="small" variant="primary" onClick={() => onSaveMock(aiMock)} title="Adds a mock serving the body of the answer">
          Save AI mock
        </Button>
      ) : null}
    </div>
  );

  if (!settings)
    return (
      <div className="stack devtools-ai">
        {tools}
        {blocked ? <p className="muted small">{blocked}</p> : null}
        <NoModel
          onSetup={openSettings}
          message={
            keyNotRemembered() ? (
              <>
                A model is set up, but its key was saved for one session only, so this panel cannot read it. In devkit's AI settings, turn
                on “Remember the key on this device” and save again (the key stays encrypted).
              </>
            ) : (
              <>
                No model configured yet. Set one up in devkit's AI settings (side panel AI tab or the options page) to ask about this
                request.
              </>
            )
          }
        />
      </div>
    );

  return (
    <div className="stack devtools-ai">
      <div className="row small">
        <b className="grow ellipsis" title={modelLabel(settings)}>
          {modelLabel(settings)}
        </b>
        {turns.length ? (
          <Button size="small" onClick={answer.reset}>
            New chat
          </Button>
        ) : null}
      </div>
      {tools}
      {blocked ? <p className="muted small">{blocked}</p> : null}
      <div className="grid2">
        {REQUEST_ACTIONS.map((a) => (
          <button
            key={a.id}
            type="button"
            className="action"
            disabled={Boolean(busy) || answer.running || reading || !capabilities}
            onClick={() => run(a)}
          >
            <strong>{a.id === "explain" && requestFailed(info, gql) ? "Explain the error" : a.label}</strong>
            <span>{a.description}</span>
          </button>
        ))}
      </div>
      <p className="muted small">
        Sends this request to {settings.providerName ?? "your model"}: URL, headers and bodies, with credentials and tokens masked.
      </p>
      {reading ? <Notice>Reading the response…</Notice> : null}
      {turns.length ? (
        <div className="chat" role="log" aria-label="Answer about this request" aria-busy={answer.running}>
          {turns.map((t, i) =>
            t.role === "user" ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: conversation order
              <div key={i} className="msg user">
                {t.display}
              </div>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: conversation order
              <AnswerView key={i} turn={t} busy={busy} cost={capabilities?.cost} />
            ),
          )}
          <div ref={endRef} />
        </div>
      ) : null}
      <textarea
        rows={2}
        aria-label="Question about this request"
        placeholder={
          history.length ? "Follow up… (Ctrl+Enter)" : "Why is this slow? Is this cacheable? Which fields does the page use… (Ctrl+Enter)"
        }
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) ask();
        }}
        style={{ fontFamily: "var(--sans)", fontSize: 13 }}
      />
      <div className="row">
        {answer.running ? (
          <Button onClick={answer.stop}>Stop</Button>
        ) : (
          <Button variant="primary" disabled={!input.trim() || Boolean(busy) || reading || !capabilities} onClick={ask}>
            Ask
          </Button>
        )}
        <span className="muted small">{history.length ? "Follow-ups reuse the request already sent." : null}</span>
      </div>
    </div>
  );
}
