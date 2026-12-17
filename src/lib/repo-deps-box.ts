import { browser } from "wxt/browser";
import { defaults, FORGE_KEY } from "./forge";

/** The old opt-in script ran only on github.com and gitlab.com. The static detector now handles both. */
export async function migrateRepoDepsBox() {
  const ids = ["devkit-repo-deps"];
  const scripts = await browser.scripting.getRegisteredContentScripts({ ids });
  if (scripts.length) await browser.scripting.unregisterContentScripts({ ids });
  const old = await browser.storage.local.get(["repoDepsBox", FORGE_KEY]);
  if (old.repoDepsBox !== undefined) {
    if (!old[FORGE_KEY]) await browser.storage.local.set({ [FORGE_KEY]: { ...defaults, packages: old.repoDepsBox !== false } });
    await browser.storage.local.remove("repoDepsBox");
  }
}
