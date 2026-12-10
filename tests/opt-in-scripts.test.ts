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
import {
  disableRepoDepsBox,
  enableRepoDepsBox,
  REPO_DEPS_BOX_KEY,
  REPO_DEPS_SCRIPT_ID,
  repoDepsBoxEnabled,
  restoreRepoDepsBox,
} from "../src/lib/repo-deps-box";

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

describe("repo deps box opt-in", () => {
  it("enable stores the flag and registers the script", async () => {
    expect(await enableRepoDepsBox()).toBe(true);
    expect(await flag(REPO_DEPS_BOX_KEY)).toBe(true);
    expect([...registered.keys()]).toEqual([REPO_DEPS_SCRIPT_ID]);
    expect(await repoDepsBoxEnabled()).toBe(true);
  });
  it("enable without the permission stores nothing", async () => {
    granted = false;
    expect(await enableRepoDepsBox()).toBe(false);
    expect(await flag(REPO_DEPS_BOX_KEY)).toBeUndefined();
    expect(registered.size).toBe(0);
  });
  it("restore registers again after an update dropped the script", async () => {
    await enableRepoDepsBox();
    registered.clear();
    expect(await repoDepsBoxEnabled()).toBe(false);
    await restoreRepoDepsBox();
    expect([...registered.keys()]).toEqual([REPO_DEPS_SCRIPT_ID]);
    expect(await repoDepsBoxEnabled()).toBe(true);
  });
  it("restore does nothing when the user never turned it on", async () => {
    await restoreRepoDepsBox();
    expect(registered.size).toBe(0);
  });
  it("restore never prompts and skips when the permission was revoked, keeping the flag", async () => {
    await enableRepoDepsBox();
    registered.clear();
    granted = false;
    await restoreRepoDepsBox();
    expect(registered.size).toBe(0);
    expect(fakeBrowser.permissions.request).not.toHaveBeenCalled();
    expect(await flag(REPO_DEPS_BOX_KEY)).toBe(true);
    expect(await repoDepsBoxEnabled()).toBe(false);
  });
  it("restore is idempotent, also when two run at once", async () => {
    await enableRepoDepsBox();
    const register = vi.mocked(fakeBrowser.scripting.registerContentScripts);
    register.mockClear();
    await restoreRepoDepsBox();
    expect(register).not.toHaveBeenCalled();
    registered.clear();
    await Promise.all([restoreRepoDepsBox(), restoreRepoDepsBox()]);
    expect([...registered.keys()]).toEqual([REPO_DEPS_SCRIPT_ID]);
  });
  it("restore adopts a registration left by an older version without the flag, even without the permission", async () => {
    registered.set(REPO_DEPS_SCRIPT_ID, { id: REPO_DEPS_SCRIPT_ID });
    granted = false;
    expect(await repoDepsBoxEnabled()).toBe(false);
    await restoreRepoDepsBox();
    expect(await flag(REPO_DEPS_BOX_KEY)).toBe(true);
    expect(await repoDepsBoxEnabled()).toBe(true);
  });
  it("disable clears the flag and unregisters", async () => {
    await enableRepoDepsBox();
    await disableRepoDepsBox();
    expect(await flag(REPO_DEPS_BOX_KEY)).toBeUndefined();
    expect(registered.size).toBe(0);
    await restoreRepoDepsBox();
    expect(registered.size).toBe(0);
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
