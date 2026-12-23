import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { useStored } from "../src/ui/hooks";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("useStored", () => {
  let echo: (value: unknown, area?: string) => void;
  beforeEach(() => {
    fakeBrowser.reset();
    vi.restoreAllMocks();
    const listeners: ((c: unknown, area: string) => void)[] = [];
    vi.spyOn(fakeBrowser.storage.onChanged, "addListener").mockImplementation(((fn: never) => listeners.push(fn)) as never);
    // Chrome tells every page, the one that wrote too, a moment after each write.
    vi.spyOn(fakeBrowser.storage.local, "set").mockResolvedValue(undefined as never);
    echo = (value, area = "local") => act(() => listeners.forEach((fn) => fn({ text: { newValue: value } }, area)));
  });

  const mount = async () => {
    const ref: { current?: [string, (v: string) => Promise<void>, boolean] } = {};
    const Probe = () => {
      ref.current = useStored("text", "");
      return null;
    };
    const root = createRoot(document.createElement("div"));
    await act(async () => root.render(createElement(Probe)));
    return { value: () => ref.current![0], type: (v: string) => act(async () => ref.current![1](v)) };
  };

  it("keeps what is being typed when the write of an earlier key comes back", async () => {
    const field = await mount();
    await field.type("a");
    await field.type("ab");
    echo("a");
    expect(field.value()).toBe("ab");
    echo("ab");
    expect(field.value()).toBe("ab");
  });

  it("follows a change made in another window", async () => {
    const field = await mount();
    await field.type("a");
    echo("a");
    echo("from elsewhere");
    expect(field.value()).toBe("from elsewhere");
  });
});
