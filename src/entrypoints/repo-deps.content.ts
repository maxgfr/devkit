import { browser } from "wxt/browser";
import { defaults, FORGE_KEY, type ForgeSettings, overrideFor } from "../lib/forge";
import { readRepoPage } from "../lib/page/repo-files";

// Check the preference before reading forge-specific markup. The injected controller
// handles later changes and removes its UI when the user turns the tools off.
export default defineContentScript({
  matches: ["<all_urls>"],
  runAt: "document_idle",
  main() {
    if (!/^https?:$/.test(location.protocol)) return;
    let loaded = false;
    const check = (value: unknown) => {
      const settings = { ...defaults, ...(value as Partial<ForgeSettings>) };
      if (loaded || (!settings.review && !settings.packages)) return;
      const host = overrideFor(settings.domains, location.host);
      if (host === "off" || (!host && !readRepoPage(null, true).site)) return;
      loaded = true;
      browser.runtime.sendMessage({ type: "devkit:forge" }).catch(() => {
        loaded = false;
      });
    };
    browser.storage.local.onChanged.addListener((changes) => {
      if (FORGE_KEY in changes) check(changes[FORGE_KEY]?.newValue);
    });
    browser.storage.local
      .get([FORGE_KEY, "repoDepsBox"])
      .then((s) => check(s[FORGE_KEY] ?? { packages: s.repoDepsBox ?? defaults.packages }));
  },
});
