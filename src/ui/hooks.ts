import { useCallback, useEffect, useRef, useState } from "react";
import { browser } from "wxt/browser";
import { ALL_SITES } from "../lib/permissions";
import { activeTab, isScriptable, originOf, originPattern, type Tab } from "../lib/tab";

/** The active tab of this window, kept up to date as the user switches and navigates. */
/** Tab id the page is pinned to (`?tab=123`, used by the popped-out panel), or null to follow the active tab. */
export const pinnedTabId = (): number | null => {
  const id = Number(new URLSearchParams(location.search).get("tab"));
  return Number.isInteger(id) && id > 0 ? id : null;
};

export function useActiveTab(): { tab: Tab | undefined; refresh: () => void } {
  const [tab, setTab] = useState<Tab | undefined>();
  const refresh = useCallback(() => {
    const pinned = pinnedTabId();
    (pinned ? browser.tabs.get(pinned) : activeTab()).then(setTab, () => setTab(undefined));
  }, []);
  useEffect(() => {
    refresh();
    const onActivated = () => refresh();
    const onUpdated = (_id: number, info: { status?: string; url?: string; title?: string }) => {
      if (info.status === "complete" || info.url || info.title) refresh();
    };
    browser.tabs.onActivated.addListener(onActivated);
    browser.tabs.onUpdated.addListener(onUpdated);
    browser.windows.onFocusChanged.addListener(onActivated);
    browser.permissions.onAdded.addListener(onActivated);
    return () => {
      browser.tabs.onActivated.removeListener(onActivated);
      browser.tabs.onUpdated.removeListener(onUpdated);
      browser.windows.onFocusChanged.removeListener(onActivated);
      browser.permissions.onAdded.removeListener(onActivated);
    };
  }, [refresh]);
  return { tab, refresh };
}

export type Access = "none" | "site" | "all" | "unscriptable" | "unknown";

/** Whether devkit may script the page in `tab`, and how to ask for it. */
export function useAccess(tab: Tab | undefined) {
  const [access, setAccess] = useState<Access>("unknown");
  const origin = originOf(tab?.url);
  const check = useCallback(async () => {
    if (await browser.permissions.contains({ origins: [ALL_SITES] })) return setAccess("all");
    if (!tab?.url) return setAccess("none");
    if (!isScriptable(tab.url)) return setAccess("unscriptable");
    const o = originOf(tab.url);
    setAccess(o && (await browser.permissions.contains({ origins: [originPattern(o)] })) ? "site" : "none");
  }, [tab?.url]);
  useEffect(() => {
    check();
    browser.permissions.onAdded.addListener(check);
    browser.permissions.onRemoved.addListener(check);
    return () => {
      browser.permissions.onAdded.removeListener(check);
      browser.permissions.onRemoved.removeListener(check);
    };
  }, [check]);
  const request = useCallback(
    async (scope: "site" | "all") => {
      const origins = scope === "all" || !origin ? [ALL_SITES] : [originPattern(origin)];
      // Shown only when the user limited devkit's site access in Chrome: requesting it back is allowed.
      const ok = await browser.permissions.request({ origins }).catch(() => false);
      await check();
      return ok;
    },
    [origin, check],
  );
  return { access, request, origin };
}

export interface AsyncState<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  run: () => Promise<void>;
  set: (value: T | undefined) => void;
}

/** Runs `fn` on demand (and on mount when `auto`), keeping the last result. Re-runs when `deps` change. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[], auto = true): AsyncState<T> {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const seq = useRef(0);
  const run = useCallback(async () => {
    const id = ++seq.current;
    setLoading(true);
    setError(null);
    try {
      const value = await fnRef.current();
      if (id === seq.current) setData(value);
    } catch (e) {
      if (id === seq.current) {
        setError(e);
        setData(undefined);
      }
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, []);
  useEffect(
    () => {
      if (auto) run();
    },
    // biome-ignore lint/correctness/useExhaustiveDependencies: deps are the caller's
    deps,
  );
  return { data, error, loading, run, set: setData };
}

const sameValue = (a: unknown, b: unknown) =>
  a === b || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));

/**
 * A value in the extension's storage, shared live across devkit pages: `local` stays on the disk, `session` is kept
 * in memory until the browser quits.
 */
export function useStored<T>(key: string, initial: T, area: "local" | "session" = "local"): [T, (value: T) => Promise<void>, boolean] {
  const [value, setValue] = useState<T>(initial);
  const [ready, setReady] = useState(false);
  /** What this page wrote and has not heard back about yet. */
  const written = useRef<unknown[]>([]);
  const stored = useRef<unknown>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: initial is a default only
  useEffect(() => {
    let alive = true;
    browser.storage[area].get(key).then((r) => {
      if (!alive) return;
      // Typed before the storage answered: that is the newer value.
      if (r[key] !== undefined && !written.current.length) {
        stored.current = r[key];
        setValue(r[key] as T);
      }
      setReady(true);
    });
    const onChanged = (changes: Record<string, { newValue?: unknown }>, changed: string) => {
      if (changed !== area || !(key in changes)) return;
      const next = changes[key]!.newValue;
      stored.current = next;
      // The echo of an earlier key press must not put back the text as it was then.
      const mine = written.current.findIndex((v) => sameValue(v, next));
      if (mine >= 0) written.current.splice(0, mine + 1);
      else setValue((next as T) ?? initial);
    };
    browser.storage.onChanged.addListener(onChanged);
    return () => {
      alive = false;
      browser.storage.onChanged.removeListener(onChanged);
    };
  }, [key, area]);
  const save = useCallback(
    async (next: T) => {
      setValue(next);
      // Chrome says nothing when the value is the one it has.
      const before = written.current.length ? written.current.at(-1) : stored.current;
      if (sameValue(before, next)) return;
      written.current.push(next);
      try {
        await browser.storage[area].set({ [key]: next });
      } catch (e) {
        written.current = written.current.filter((v) => v !== next);
        throw e;
      }
    },
    [key, area],
  );
  return [value, save, ready];
}

/**
 * A stored text that reaches the storage only once the page has been drawn with it. For a pattern whose search may
 * never end: the panel it freezes opens again with the last one that worked.
 */
export function useStoredDraft(key: string, initial: string): [string, (value: string) => void] {
  const [stored, store] = useStored(key, initial);
  const [draft, setDraft] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: written when the draft changes, not when another page does
  useEffect(() => {
    if (draft !== null && draft !== stored) store(draft).catch(() => undefined);
  }, [draft]);
  return [draft ?? stored, setDraft];
}
