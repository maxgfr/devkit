// Options › Backup: request rules and environment groups as a file.
import { browser } from "wxt/browser";
import { type NetRule, readRuleFile, RULES_KEY, saveRules } from "./dnr";
import { type EnvGroup, ENVS_KEY, readEnvs, saveEnvs } from "./envs";

export async function backupText(): Promise<string> {
  const data = await browser.storage.local.get([RULES_KEY, ENVS_KEY]);
  return JSON.stringify({ version: 1, ...data }, null, 2);
}

/** Restores what the file holds. The whole file is read first: a wrong one changes nothing. */
export async function restoreBackup(text: string): Promise<{ rules: number | null; envs: number | null }> {
  const data = JSON.parse(text) as Record<string, unknown> | null;
  const part = <T>(key: string, read: (v: unknown) => T[] | null, what: string): T[] | null => {
    if (data?.[key] === undefined) return null;
    const list = read(data[key]);
    if (!list) throw new Error(`the ${what} of this file cannot be read`);
    return list;
  };
  const rules = part<NetRule>(RULES_KEY, readRuleFile, "request rules");
  const envs = part<EnvGroup>(ENVS_KEY, readEnvs, "environment groups");
  if (!rules && !envs) throw new Error("this is not a devkit backup");
  if (rules) await saveRules(rules);
  if (envs) await saveEnvs(envs);
  return { rules: rules?.length ?? null, envs: envs?.length ?? null };
}
