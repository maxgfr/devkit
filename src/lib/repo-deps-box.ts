// The opt-in "Dependencies" box on github.com and gitlab.com repository pages: a content script registered at
// runtime once the user grants access to those two sites only.
import { disableOptIn, enableOptIn, type OptInScripts, optInEnabled, restoreOptIn } from "./opt-in-scripts";

export const REPO_DEPS_SCRIPT_ID = "devkit-repo-deps";
export const REPO_DEPS_ORIGINS = ["https://github.com/*", "https://gitlab.com/*"];
export const REPO_DEPS_BOX_KEY = "repoDepsBox";

export const REPO_DEPS_BOX: OptInScripts = {
  key: REPO_DEPS_BOX_KEY,
  need: { origins: REPO_DEPS_ORIGINS },
  scripts: [
    {
      id: REPO_DEPS_SCRIPT_ID,
      js: ["content-scripts/repo-deps.js"],
      matches: REPO_DEPS_ORIGINS,
      runAt: "document_idle",
      allFrames: false,
      persistAcrossSessions: true,
    },
  ],
};

export const repoDepsBoxEnabled = () => optInEnabled(REPO_DEPS_BOX);

/** Asks for github.com and gitlab.com (call it from a click) and registers the box. Resolves to whether it is on. */
export const enableRepoDepsBox = () => enableOptIn(REPO_DEPS_BOX);

export const disableRepoDepsBox = () => disableOptIn(REPO_DEPS_BOX);

/** From the background: registers the box again after an update dropped it. */
export const restoreRepoDepsBox = () => restoreOptIn(REPO_DEPS_BOX);
