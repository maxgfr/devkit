// Opt-in features that run as content scripts registered at runtime. Chromium drops those registrations when the
// extension updates, so a flag in storage.local is the source of truth and the background registers them again.
import { browser } from "wxt/browser";
import { ensurePermission, hasPermission, type PermissionNeed } from "./permissions";

export interface OptInScript {
  id: string;
  js: string[];
  matches: string[];
  runAt: "document_start" | "document_end" | "document_idle";
  world?: "ISOLATED" | "MAIN";
  allFrames: boolean;
  persistAcrossSessions: boolean;
}

export interface OptInScripts {
  /** storage.local key of the "user turned it on" flag. */
  key: string;
  need: PermissionNeed;
  scripts: OptInScript[];
}

const ids = (feature: OptInScripts) => feature.scripts.map((s) => s.id);

async function registeredIds(feature: OptInScripts): Promise<Set<string>> {
  return new Set((await browser.scripting.getRegisteredContentScripts({ ids: ids(feature) })).map((s) => s.id));
}

async function flagged(feature: OptInScripts): Promise<boolean> {
  return (await browser.storage.local.get(feature.key))[feature.key] === true;
}

/** Registers whichever of the feature's scripts are missing. Safe to call twice at once. */
async function register(feature: OptInScripts): Promise<void> {
  const present = await registeredIds(feature);
  const missing = feature.scripts.filter((s) => !present.has(s.id));
  if (!missing.length) return;
  try {
    await browser.scripting.registerContentScripts(missing as never);
  } catch (e) {
    // "Duplicate script ID": a concurrent call (another view, the background) got there first.
    if ((await registeredIds(feature)).size < feature.scripts.length) throw e;
  }
}

/** On when the user turned it on and every script is registered: a flag alone (permission revoked) reads as off. */
export async function optInEnabled(feature: OptInScripts): Promise<boolean> {
  if (!(await flagged(feature))) return false;
  return (await registeredIds(feature)).size === feature.scripts.length;
}

/** Asks for the permission (call it from a click), remembers the choice and registers. Resolves to whether it is on. */
export async function enableOptIn(feature: OptInScripts): Promise<boolean> {
  if (!(await ensurePermission(feature.need))) return false;
  await browser.storage.local.set({ [feature.key]: true });
  await register(feature);
  return true;
}

export async function disableOptIn(feature: OptInScripts): Promise<void> {
  await browser.storage.local.remove(feature.key);
  const present = [...(await registeredIds(feature))];
  if (present.length) await browser.scripting.unregisterContentScripts({ ids: present });
}

/**
 * Registers the feature again if the user turned it on, from the background: never prompts. Without the permission
 * (revoked since) it does nothing but keeps the flag, so granting access again brings the feature back.
 */
export async function restoreOptIn(feature: OptInScripts): Promise<void> {
  if ((await browser.storage.local.get(feature.key))[feature.key] === undefined) {
    // Turned on by a version without the flag and still registered: adopt it, or it would read as off while it runs.
    if ((await registeredIds(feature)).size === feature.scripts.length) await browser.storage.local.set({ [feature.key]: true });
  }
  if (!(await flagged(feature)) || !(await hasPermission(feature.need))) return;
  await register(feature);
}
