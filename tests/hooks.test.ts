import { act, createElement, type FunctionComponent } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { useStored, useStoredDraft } from "../src/ui/hooks";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface Field {
  value: string;
  type: (v: string) => unknown;
  /** Called while the page is being drawn, with the value it is drawn with. */
  onDraw?: (value: string) => void;
}

function StoredField({ field }: { field: Field }) {
  const [value, setValue] = useStored("text", "");
  Object.assign(field, { value, type: setValue });
  return null;
}

function DraftField({ field }: { field: Field }) {
  const [value, setValue] = useStoredDraft("text", "a");
  Object.assign(field, { value, type: setValue });
  field.onDraw?.(value);
  return null;
}

let set: { mock: { calls: unknown[][] } };
let echo: (value: unknown) => void;

beforeEach(() => {
  fakeBrowser.reset();
  vi.restoreAllMocks();
  const listeners: ((changes: unknown, area: string) => void)[] = [];
  vi.spyOn(fakeBrowser.storage.onChanged, "addListener").mockImplementation(((fn: never) => listeners.push(fn)) as never);
  set = vi.spyOn(fakeBrowser.storage.local, "set").mockResolvedValue(undefined as never);
  // Chrome tells every page, the one that wrote too, a moment after each write.
  echo = (value) =>
    act(() => {
      for (const fn of listeners) fn({ text: { newValue: value } }, "local");
    });
});

const mount = async (component: FunctionComponent<{ field: Field }>, onDraw?: Field["onDraw"]) => {
  const field: Field = { value: "", type: () => undefined, onDraw };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(createElement(component, { field })));
  return { value: () => field.value, type: (v: string) => act(async () => void field.type(v)) };
};

describe("useStored", () => {
  it("keeps what is being typed when the write of an earlier key comes back", async () => {
    const field = await mount(StoredField);
    await field.type("a");
    await field.type("ab");
    echo("a");
    expect(field.value()).toBe("ab");
    echo("ab");
    expect(field.value()).toBe("ab");
  });

  it("follows a change made in another window", async () => {
    const field = await mount(StoredField);
    await field.type("a");
    echo("a");
    echo("from elsewhere");
    expect(field.value()).toBe("from elsewhere");
  });
});

describe("useStoredDraft", () => {
  it("stores a pattern only once the page was drawn with it: one that freezes the panel is not kept", async () => {
    const stored: number[] = [];
    // Where the regex tester searches: a search without an end would stop here.
    const field = await mount(DraftField, (value) => {
      if (value === "(a+)+$") stored.push(set.mock.calls.length);
    });
    await field.type("(a+)+$");
    expect(stored[0]).toBe(0);
    expect(set).toHaveBeenCalledWith({ text: "(a+)+$" });
  });
});
