// "Ask AI" pieces of the Utils tools: a regex or a cron expression from a description, a JWT or
// response headers explained, and a CSP written for the page. Every answer is checked locally
// (compiled, explained or parsed) before it is offered. Loaded lazily: it pulls in the AI stack.
import { useEffect, useMemo, useState } from "react";
import {
  cronPrompt,
  cspWriterPrompt,
  headerChecks,
  headersPrompt,
  jwtPrompt,
  maskHeaders,
  parseCronAnswer,
  parseCspAnswer,
  parseHeaderLines,
  parseRegexAnswer,
  regexPrompt,
  UTILS_SYSTEM_PROMPT,
} from "../../lib/ai/utils-ai";
import { fetchHeaders } from "../../lib/headers";
import { explainCron } from "../../lib/utils/cron";
import { runRegex } from "../../lib/utils/regex";
import { AnswerView, NoModel, useAnswer, useModel } from "../ai-chat";
import { Button, Checks, Code, CopyButton, Empty, ErrorText, Notice, Section } from "../components";
import { useNav } from "../nav";
import { AccessGate, usePage } from "../page";
import { PolicyView, usePageCsp } from "./security";
import { CronResult } from "./utils";

/** One question, one answer: each ask starts afresh. `wanted` is set when asked with no model configured. */
function useOneShot() {
  const model = useModel();
  const answer = useAnswer(model);
  const [wanted, setWanted] = useState(false);
  const turn = answer.turns[answer.turns.length - 1];
  const last = turn?.role === "assistant" ? turn : undefined;
  const done = Boolean(last?.stop) && !last?.error && last?.stop !== "aborted";
  const ask = (user: string, display: string) => {
    if (!model.settings) return setWanted(true);
    setWanted(false);
    void answer.ask({ system: UTILS_SYSTEM_PROMPT, user, display, fresh: true });
  };
  return { model, answer, last, done, ask, wanted, ready: Boolean(model.settings && model.capabilities) };
}

/** NoModel, opening the AI settings in the side panel when there is one (the options page elsewhere). */
function SetupModel({ message }: { message?: string }) {
  const nav = useNav();
  return <NoModel message={message} onSetup={nav ? () => nav({ panel: "ai-settings" }) : undefined} />;
}

function AskButton({
  ai,
  disabled,
  onClick,
  label = "Ask AI",
}: {
  ai: ReturnType<typeof useOneShot>;
  disabled?: boolean;
  onClick: () => void;
  label?: string;
}) {
  return ai.answer.running ? (
    <Button onClick={ai.answer.stop}>Stop</Button>
  ) : (
    <Button variant="primary" disabled={disabled || ai.model.loading || Boolean(ai.answer.busy)} onClick={onClick}>
      {label}
    </Button>
  );
}

function Answer({ ai }: { ai: ReturnType<typeof useOneShot> }) {
  return ai.last ? <AnswerView turn={ai.last} busy={ai.answer.busy} cost={ai.model.capabilities?.cost} /> : null;
}

/* Regex */

export function RegexAi({ sample, onUse }: { sample: string; onUse: (pattern: string, flags: string) => void }) {
  const ai = useOneShot();
  const [description, setDescription] = useState("");
  const parsed = useMemo(() => (ai.done && ai.last ? parseRegexAnswer(ai.last.display) : null), [ai.done, ai.last]);
  const check = parsed ? runRegex(parsed.pattern, parsed.flags, sample) : null;
  const go = () => description.trim() && ai.ask(regexPrompt(description, sample), description);
  return (
    <div className="stack">
      <div className="row">
        <input
          aria-label="Describe what to match"
          className="grow"
          style={{ width: "auto" }}
          placeholder="Describe what to match, e.g. prices like 12,50 € (sends the test text too)"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && go()}
        />
        <AskButton ai={ai} disabled={!description.trim()} onClick={go} />
      </div>
      {ai.wanted && !ai.model.settings ? (
        <SetupModel message="No model configured yet: set one up to write a regex from a description." />
      ) : null}
      {parsed ? (
        <div className="card row">
          <code className="grow break mono">
            /{parsed.pattern}/{parsed.flags}
          </code>
          <span className="small muted">
            {check?.error ?? `${check?.matches.length ?? 0} match${check?.matches.length === 1 ? "" : "es"} in the test text`}
          </span>
          <Button size="small" variant="primary" onClick={() => onUse(parsed.pattern, parsed.flags)}>
            Use in tester
          </Button>
        </div>
      ) : ai.done ? (
        <Notice kind="warn">The answer holds no regex that compiles. Rephrase the description and ask again.</Notice>
      ) : null}
      <Answer ai={ai} />
    </div>
  );
}

/* Cron */

export function CronAi({ onUse }: { onUse: (expression: string) => void }) {
  const ai = useOneShot();
  const [sentence, setSentence] = useState("");
  const expression = useMemo(() => (ai.done && ai.last ? parseCronAnswer(ai.last.display) : null), [ai.done, ai.last]);
  const explained = useMemo(() => (expression ? explainCron(expression) : null), [expression]);
  const go = () => sentence.trim() && ai.ask(cronPrompt(sentence), sentence);
  return (
    <div className="stack">
      <div className="row">
        <input
          aria-label="Describe the schedule"
          className="grow"
          style={{ width: "auto" }}
          placeholder="Describe the schedule, e.g. every weekday at 9:30 and 17:30"
          value={sentence}
          onChange={(e) => setSentence(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && go()}
        />
        <AskButton ai={ai} disabled={!sentence.trim()} onClick={go} />
      </div>
      {ai.wanted && !ai.model.settings ? <SetupModel message="No model configured yet: set one up to turn a sentence into cron." /> : null}
      {expression && explained ? (
        <div className="card stack">
          <div className="row">
            <code className="grow mono">{expression}</code>
            <Button size="small" variant="primary" onClick={() => onUse(expression)}>
              Use
            </Button>
          </div>
          <CronResult value={explained} />
        </div>
      ) : ai.done ? (
        <Notice kind="warn">The answer holds no cron expression devkit can read. Rephrase the schedule and ask again.</Notice>
      ) : null}
      <Answer ai={ai} />
    </div>
  );
}

/* JWT */

export function JwtAi({ token }: { token: string }) {
  const ai = useOneShot();
  const [error, setError] = useState<unknown>(null);
  // A new token makes the previous explanation stale.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on token change only
  useEffect(() => {
    ai.answer.reset();
    setError(null);
  }, [token]);
  const go = () => {
    try {
      ai.ask(jwtPrompt(token), "Explain this token");
      setError(null);
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="stack">
      <div className="row">
        <AskButton ai={ai} label="Explain this token" onClick={go} />
        <span className="small muted grow">Sends the header and the payload with personal data masked, never the signature.</span>
      </div>
      <ErrorText error={error} />
      {ai.wanted && !ai.model.settings ? <SetupModel message="No model configured yet: set one up to have tokens explained." /> : null}
      <Answer ai={ai} />
    </div>
  );
}

/* Response headers */

export function HeaderExplain() {
  const page = usePage();
  const ai = useOneShot();
  const [text, setText] = useState("");
  const [url, setUrl] = useState<string | undefined>();
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const pairs = useMemo(() => parseHeaderLines(text), [text]);
  const masked = useMemo(() => maskHeaders(pairs), [pairs]);
  const checks = useMemo(() => (pairs.length ? headerChecks(masked, url) : null), [masked, url, pairs.length]);

  const fromTab = async () => {
    if (!page.canScript || !page.url) return;
    setFetching(true);
    setError(null);
    try {
      const res = await fetchHeaders(page.url);
      setText(
        Object.entries(res.headers)
          .map(([k, v]) => `${k}: ${v}`)
          .join("\n"),
      );
      setUrl(res.url);
    } catch (e) {
      setError(e);
    } finally {
      setFetching(false);
    }
  };
  // Start from the current tab's response, unless something was pasted already.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per page
  useEffect(() => {
    if (!text.trim()) fromTab();
  }, [page.url, page.canScript]);

  return (
    <>
      {!ai.model.settings && !ai.model.loading ? <SetupModel /> : null}
      <Section
        title="Explain headers"
        actions={
          <>
            <Button size="small" busy={fetching} disabled={!page.canScript} onClick={fromTab}>
              From this tab
            </Button>
            <Button
              size="small"
              onClick={async () => {
                setText(await navigator.clipboard.readText());
                setUrl(undefined);
              }}
            >
              Paste
            </Button>
          </>
        }
        hint="Response headers as name: value lines, pasted or read from the current tab (fetched again; the browser hides Set-Cookie). Cookie values, credentials and personal data are masked before anything is sent."
      >
        <textarea
          aria-label="Response headers"
          rows={8}
          className="mono"
          value={text}
          placeholder={"content-type: text/html\ncache-control: no-store\nstrict-transport-security: max-age=63072000"}
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
        />
        <ErrorText error={error} />
        {url ? <span className="small muted ellipsis">From {url}</span> : null}
        {pairs.length ? (
          <details>
            <summary className="small muted">
              What is sent: {pairs.length} header{pairs.length === 1 ? "" : "s"}, masked
            </summary>
            <Code text={masked.map(([k, v]) => `${k}: ${v}`).join("\n")} />
          </details>
        ) : text.trim() ? (
          <Notice kind="warn">No name: value line found.</Notice>
        ) : null}
        <div className="row">
          <AskButton
            ai={ai}
            label="Explain headers"
            disabled={!pairs.length || !ai.ready}
            onClick={() => ai.ask(headersPrompt(pairs, url), "Explain these headers")}
          />
        </div>
      </Section>
      <Answer ai={ai} />
      {checks ? (
        <Section title={`devkit checks (grade ${checks.grade})`} hint="Sent with the headers as a starting point for the model.">
          <h3>Security</h3>
          <Checks checks={checks.security} />
          <h3>Caching & delivery</h3>
          <Checks checks={checks.caching} />
        </Section>
      ) : null}
    </>
  );
}

/* CSP writer */

export function CspWriter() {
  const page = usePage();
  const ai = useOneShot();
  const { surface, headers, policies, https, xfo, starter } = usePageCsp();
  const snap = surface.data;
  const result = useMemo(
    () => (ai.done && ai.last ? parseCspAnswer(ai.last.display, { https, xfo }) : null),
    [ai.done, ai.last, https, xfo],
  );
  const write = () => {
    if (!starter) return;
    ai.ask(
      cspWriterPrompt({
        url: page.url,
        starter,
        current: policies,
        xfo,
        inline: snap
          ? { scripts: snap.inlineScripts, handlers: snap.inlineHandlers, styles: snap.inlineStyles, styleAttributes: snap.styleAttributes }
          : undefined,
      }),
      "Write a CSP for this page",
    );
  };
  return (
    <AccessGate>
      {!ai.model.settings && !ai.model.loading ? <SetupModel /> : null}
      <Section
        title="CSP writer"
        actions={
          <Button
            size="small"
            onClick={() => {
              headers.run();
              surface.run();
            }}
          >
            Refresh
          </Button>
        }
        hint="Asks your model for an enforced Content-Security-Policy, a Report-Only rollout plan and server snippets. Sends the page's origin, devkit's starter policy (built from the origins the page loaded) and the current policy; the returned policy is parsed and checked by devkit."
      >
        <ErrorText error={headers.error ?? surface.error} />
        {starter ? (
          <>
            <h3>Starter policy</h3>
            <pre className="code">{starter.policy.split("; ").join(";\n")}</pre>
            <span className="small muted">
              {policies.length
                ? `The page's current ${policies.length === 1 ? "policy is" : `${policies.length} policies are`} sent too.`
                : "The page has no Content-Security-Policy yet."}
            </span>
          </>
        ) : (
          <Empty>{surface.loading || headers.loading ? "Reading the page…" : "Nothing read from the page yet."}</Empty>
        )}
        <div className="row">
          <AskButton ai={ai} label="Write the policy" disabled={!starter || headers.loading || !ai.ready} onClick={write} />
        </div>
      </Section>
      {result ? (
        <Section
          title="Proposed policy, checked by devkit"
          actions={
            <>
              <CopyButton text={`Content-Security-Policy-Report-Only: ${result.policy}`} label="Copy as Report-Only" />
              <CopyButton text={`Content-Security-Policy: ${result.policy}`} label="Copy header" />
            </>
          }
        >
          <PolicyView policy={result.parsed} findings={result.findings} />
        </Section>
      ) : ai.done ? (
        <Notice kind="warn">The answer has no ```csp block devkit can parse. Ask again.</Notice>
      ) : null}
      <Answer ai={ai} />
    </AccessGate>
  );
}
