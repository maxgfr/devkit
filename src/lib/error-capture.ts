// Opt-in error capture on every page from its first script: errors-main.content.ts records in the MAIN world,
// errors-relay.content.ts forwards the count to the badge. Both are registered at runtime, with access to all sites.
import { disableOptIn, enableOptIn, type OptInScripts, optInEnabled, restoreOptIn } from "./opt-in-scripts";
import { ALL_SITES } from "./permissions";

export const ERROR_CAPTURE_KEY = "errorCapture";

export const ERROR_CAPTURE: OptInScripts = {
  key: ERROR_CAPTURE_KEY,
  need: { origins: [ALL_SITES] },
  scripts: [
    {
      id: "devkit-errors-main",
      js: ["content-scripts/errors-main.js"],
      matches: ["<all_urls>"],
      runAt: "document_start",
      world: "MAIN",
      allFrames: false,
      persistAcrossSessions: true,
    },
    {
      id: "devkit-errors-relay",
      js: ["content-scripts/errors-relay.js"],
      matches: ["<all_urls>"],
      runAt: "document_start",
      allFrames: false,
      persistAcrossSessions: true,
    },
  ],
};

export const errorCaptureEnabled = () => optInEnabled(ERROR_CAPTURE);

/** Asks for all sites (call it from a click) and registers the capture. Resolves to whether it is on. */
export const enableErrorCapture = () => enableOptIn(ERROR_CAPTURE);

export const disableErrorCapture = () => disableOptIn(ERROR_CAPTURE);

/** From the background: registers the capture again after an update dropped it. */
export const restoreErrorCapture = () => restoreOptIn(ERROR_CAPTURE);
