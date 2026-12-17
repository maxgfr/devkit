import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import {
  disableErrorCapture,
  ERROR_CAPTURE,
  ERROR_CAPTURE_KEY,
  enableErrorCapture,
  errorCaptureEnabled,
  restoreErrorCapture,
} from "../src/lib/error-capture";
import { migrateRepoDepsBox } from "../src/lib/repo-deps-box";
import { defaults, FORGE_KEY } from "../src/lib/forge";
// fake-browser does not implement scripting or permissions: an in-memory registry and a granted switch stand in.
let registered: Map<string, { id: string }>;
let granted: boolean;

beforeEach(() => {
  fakeBrowser.reset();
  vi.restoreAllMocks();
  registered = new Map();
  granted = true;
  vi.spyOn(fakeBrowser.permissions, "contains").mockImplementation((async () => granted) as never);
  vi.spyOn(fakeBrowser.permissions, "request").mockImplementation((async () => granted) as never);
  vi.spyOn(fakeBrowser.scripting, "getRegisteredContentScripts").mockImplementation((async (filter?: { ids?: string[] }) =>
    [...registered.values()].filter((s) => !filter?.ids || filter.ids.includes(s.id))) as never);
  vi.spyOn(fakeBrowser.scripting, "registerContentScripts").mockImplementation((async (scripts: { id: string }[]) => {
    for (const s of scripts) {
      if (registered.has(s.id)) throw new Error(`Duplicate script ID '${s.id}'`);
      registered.set(s.id, s);
    }
  }) as never);
  vi.spyOn(fakeBrowser.scripting, "unregisterContentScripts").mockImplementation((async (filter?: { ids?: string[] }) => {
    for (const id of filter?.ids ?? []) registered.delete(id);
  }) as never);
});

const flag = async (key: string) => (await fakeBrowser.storage.local.get(key))[key];

describe("repository detector migration", () => {
  it.each([true, false])("preserves an explicit %s and retires the old injection", async (packages) => {
    registered.set("devkit-repo-deps", { id: "devkit-repo-deps" });
    await fakeBrowser.storage.local.set({ repoDepsBox: packages });
    await migrateRepoDepsBox();
    await migrateRepoDepsBox();
    expect(registered.size).toBe(0);
    expect(await flag(FORGE_KEY)).toEqual({ ...defaults, packages });
    expect(await flag("repoDepsBox")).toBeUndefined();
  });
  it("enables packages, review and registry lookups by default", () => {
    expect(defaults).toMatchObject({ packages: true, review: true, enrich: true });
  });
});
describe("error capture opt-in", () => {
  const ids = ERROR_CAPTURE.scripts.map((s) => s.id);
  it("enable stores the flag and registers both scripts, the recorder in the MAIN world", async () => {
    expect(await enableErrorCapture()).toBe(true);
    expect(await flag(ERROR_CAPTURE_KEY)).toBe(true);
    expect([...registered.keys()]).toEqual(ids);
    expect(registered.get("devkit-errors-main")).toMatchObject({ world: "MAIN", runAt: "document_start" });
    expect(await errorCaptureEnabled()).toBe(true);
  });
  it("restore registers only what is missing", async () => {
    await enableErrorCapture();
    registered.delete("devkit-errors-relay");
    expect(await errorCaptureEnabled()).toBe(false);
    await restoreErrorCapture();
    expect([...registered.keys()].sort()).toEqual([...ids].sort());
  });
  it("restore does not adopt a partial legacy registration", async () => {
    registered.set("devkit-errors-main", { id: "devkit-errors-main" });
    await restoreErrorCapture();
    expect(await flag(ERROR_CAPTURE_KEY)).toBeUndefined();
    expect([...registered.keys()]).toEqual(["devkit-errors-main"]);
  });
  it("restore skips without the flag or without the permission", async () => {
    await restoreErrorCapture();
    expect(registered.size).toBe(0);
    await fakeBrowser.storage.local.set({ [ERROR_CAPTURE_KEY]: true });
    granted = false;
    await restoreErrorCapture();
    expect(registered.size).toBe(0);
  });
  it("disable clears the flag and unregisters both scripts", async () => {
    await enableErrorCapture();
    await disableErrorCapture();
    expect(await flag(ERROR_CAPTURE_KEY)).toBeUndefined();
    expect(registered.size).toBe(0);
  });
});
