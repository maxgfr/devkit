import { lazy, Suspense } from "react";
import { browser } from "wxt/browser";
import { ENVS_KEY } from "../lib/envs";
import { loadRules, RULES_KEY, saveRules } from "../lib/dnr";
import { DATA_VIEWER_AUTO_KEY } from "../lib/data-viewer-settings";
import { ALL_SITES } from "../lib/permissions";
import { Button, download, Notice, Section, ToastProvider, useToast } from "./components";
import { useAsync, useStored } from "./hooks";
import { CruxSettings } from "./panels/crux";
import { disableErrorCapture, enableErrorCapture, errorCaptureEnabled } from "../lib/error-capture";
import { defaults, FORGE_KEY } from "../lib/forge";

const AiSettings = lazy(() => import("./panels/ai").then((m) => ({ default: m.AiSettings })));

const OPTIONAL = [
  ["browsingData", "Clear cache and site data"],
  ["cookies", "Cookie editor"],
  ["contentSettings", "Block JavaScript per site"],
  ["webRequest", "Redirect path: watch navigations hop by hop (read-only)"],
  ["webNavigation", "Redirect path: tell client redirects (meta refresh, JavaScript) apart"],
] as const;

function Permissions() {
  const toast = useToast();
  const perms = useAsync(async () => {
    const all = await browser.permissions.getAll();
    return { permissions: all.permissions ?? [], origins: all.origins ?? [] };
  }, []);
  const has = (p: string) => perms.data?.permissions.includes(p as never);
  const allSites = perms.data?.origins.includes(ALL_SITES);
  // Sites granted one by one only matter while access to all sites is limited in Chrome's settings.
  const sites = allSites ? [] : (perms.data?.origins ?? []).filter((o) => o !== ALL_SITES);
  return (
    <Section
      title="Permissions"
      hint="Access to all sites is asked at install. devkit asks for each other permission the first time a tool needs it; you can grant or revoke those here."
    >
      <table className="kv prose">
        <tbody>
          <tr>
            <th>Access to all sites</th>
            <td>
              <div className="row">
                <span className="grow">
                  {allSites ? "granted" : "limited in Chrome's extension settings"} — formats data pages, lets the tools read the page in
                  the tab, check links, rewrite requests, capture errors.
                </span>
                {allSites ? null : (
                  <Button
                    size="small"
                    variant="primary"
                    onClick={async () => {
                      await browser.permissions.request({ origins: [ALL_SITES] }).catch(() => false);
                      perms.run();
                    }}
                  >
                    Grant
                  </Button>
                )}
                {/* A permission asked at install cannot be revoked from the extension: Chrome's page for devkit can limit it. */}
                <Button size="small" onClick={() => browser.tabs.create({ url: `chrome://extensions/?id=${browser.runtime.id}` })}>
                  Manage site access
                </Button>
              </div>
            </td>
          </tr>
          {OPTIONAL.map(([p, label]) => (
            <tr key={p}>
              <th>{p}</th>
              <td>
                <div className="row">
                  <span className="grow">
                    {has(p) ? "granted" : "not granted"} — {label}
                  </span>
                  {has(p) ? (
                    <Button
                      size="small"
                      onClick={async () => {
                        await browser.permissions.remove({ permissions: [p] });
                        perms.run();
                      }}
                    >
                      Revoke
                    </Button>
                  ) : (
                    <Button
                      size="small"
                      onClick={async () => {
                        await browser.permissions.request({ permissions: [p] });
                        perms.run();
                      }}
                    >
                      Grant
                    </Button>
                  )}
                </div>
              </td>
            </tr>
          ))}
          {sites.length ? (
            <tr>
              <th>Single sites</th>
              <td>
                <div className="row">
                  <span className="grow">{sites.join(", ")}</span>
                  <Button
                    size="small"
                    onClick={async () => {
                      try {
                        await browser.permissions.remove({ origins: sites });
                        toast("Site access revoked.");
                      } catch {
                        toast("Chrome keeps these sites: limit them from Manage site access.", true);
                      }
                      perms.run();
                    }}
                  >
                    Revoke all
                  </Button>
                </div>
              </td>
            </tr>
          ) : null}
        </tbody>
      </table>
    </Section>
  );
}

function Capture() {
  const toast = useToast();
  const state = useAsync(errorCaptureEnabled, []);
  return (
    <Section
      title="Error capture"
      hint="Records JavaScript errors, failed resources and console.error on every page from its first script, and shows the count on the toolbar icon."
    >
      <div className="row">
        <span className="grow">{state.data ? "On" : "Off"}</span>
        {state.data ? (
          <Button
            onClick={async () => {
              await disableErrorCapture();
              state.run();
            }}
          >
            Turn off
          </Button>
        ) : (
          <Button
            variant="primary"
            onClick={async () => ((await enableErrorCapture()) ? state.run() : toast("Needs access to all sites.", true))}
          >
            Turn on
          </Button>
        )}
      </div>
    </Section>
  );
}

function JsonViewer() {
  const [on, setOn, ready] = useStored(DATA_VIEWER_AUTO_KEY, true);
  return (
    <Section
      title="Data page viewer"
      hint="Formats data documents opened in a tab: JSON (API responses, .json files) and YAML as a collapsible tree, XML, RSS and Atom as an element tree with a feed summary, CSV and TSV as a sortable table, JSON Lines as one tree per line; with a filter, copyable paths and a download. Turned off, the palette's “Format this data page” still formats the current tab on demand."
    >
      <div className="row">
        <span className="grow">Format data pages (JSON, XML, CSV, YAML): {ready ? (on ? "On" : "Off") : "…"}</span>
        {!ready ? null : on ? (
          <Button onClick={() => setOn(false)}>Turn off</Button>
        ) : (
          <Button variant="primary" onClick={() => setOn(true)}>
            Turn on
          </Button>
        )}
      </div>
    </Section>
  );
}

function CodeHosting() {
  const [prefs, save] = useStored(FORGE_KEY, defaults);
  return (
    <Section title="Code hosting" hint="GitHub, GitLab, Codeberg, Forgejo and Gitea, including self-hosted sites.">
      {(
        [
          ["packages", "Show packages below the README or file list"],
          ["review", "Show review tools on pull and merge requests"],
          ["enrich", "Send package names to public registries for descriptions and latest versions, including on private repositories"],
        ] as const
      ).map(([key, title]) => (
        <p key={key}>
          <label>
            <input type="checkbox" checked={prefs[key]} onChange={(e) => save({ ...prefs, [key]: e.target.checked })} /> {title}
          </label>
        </p>
      ))}
      <label>
        Domain overrides
        <textarea
          rows={4}
          value={prefs.domains}
          placeholder={"git.example.com gitlab\ncode.example.org off"}
          onChange={(e) => save({ ...prefs, domains: e.target.value })}
        />
      </label>
      <p className="small muted">One host per line, followed by github, gitlab, forgejo, gitea or off. A host alone disables page tools.</p>
      <label>
        Hide paths matching
        <input value={prefs.pattern} placeholder="vendor/*, *.snap" onChange={(e) => save({ ...prefs, pattern: e.target.value })} />
      </label>
      <Button onClick={() => save({ ...prefs, hidden: [], pattern: "" })}>Reset review filters</Button>
    </Section>
  );
}

function Backup() {
  const toast = useToast();
  return (
    <Section title="Backup" hint="Request rules and environment groups. AI keys are never exported.">
      <div className="row">
        <Button
          onClick={async () => {
            const data = await browser.storage.local.get([RULES_KEY, ENVS_KEY]);
            download("devkit-backup.json", JSON.stringify({ version: 1, ...data }, null, 2));
          }}
        >
          Export
        </Button>
        <Button
          onClick={() => {
            const input = document.createElement("input");
            input.type = "file";
            input.accept = "application/json";
            input.onchange = async () => {
              const f = input.files?.[0];
              if (!f) return;
              try {
                const data = JSON.parse(await f.text());
                if (data[ENVS_KEY]) await browser.storage.local.set({ [ENVS_KEY]: data[ENVS_KEY] });
                if (data[RULES_KEY]) await saveRules(data[RULES_KEY]);
                toast(`Restored ${(await loadRules()).length} rules and ${(data[ENVS_KEY] ?? []).length} env groups.`);
              } catch (e) {
                toast(`Import failed: ${e}`, true);
              }
            };
            input.click();
          }}
        >
          Import
        </Button>
      </div>
    </Section>
  );
}

export function OptionsApp() {
  return (
    <ToastProvider>
      <div className="options">
        <header className="row options-head">
          <img src="/icon/48.png" alt="" width={32} height={32} />
          <div>
            <h1>devkit</h1>
            <span className="muted small">Settings</span>
          </div>
        </header>
        <Suspense fallback={<p className="muted">Loading…</p>}>
          <AiSettings />
        </Suspense>
        <CruxSettings />
        <Permissions />
        <Capture />
        <JsonViewer />
        <CodeHosting />
        <Backup />
        <Section title="Keyboard shortcuts">
          <Notice>
            <span className="grow">Alt+Shift+D palette · Alt+Shift+S side panel · Alt+Shift+X fresh start.</span>
            <Button size="small" onClick={() => browser.tabs.create({ url: "chrome://extensions/shortcuts" })}>
              Change
            </Button>
          </Notice>
        </Section>
      </div>
    </ToastProvider>
  );
}
