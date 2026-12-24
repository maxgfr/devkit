import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamHandlers, StreamOutcome } from "../src/lib/ai/run";
import { type Answer, useAnswer } from "../src/ui/ai-chat";

interface FakeStream {
  signal: AbortSignal;
  handlers: StreamHandlers;
  resolve: (outcome: StreamOutcome) => void;
}

const streams: FakeStream[] = [];

vi.mock("../src/lib/ai/run", () => ({
  capabilitiesOf: vi.fn(),
  streamAnswer: vi.fn(
    (_settings: unknown, _system: string, _messages: unknown, options: { signal: AbortSignal }, handlers: StreamHandlers) =>
      new Promise<StreamOutcome>((resolve) => streams.push({ signal: options.signal, handlers, resolve })),
  ),
}));

const model = { settings: { providerId: "test", model: "m" } as never, capabilities: { contextWindow: 8000 } as never };

function Probe({ out }: { out: { current: Answer | null } }) {
  out.current = useAnswer(model);
  return null;
}

function renderAnswer() {
  const ref: { current: Answer | null } = { current: null };
  const host = document.createElement("div");
  const root = createRoot(host);
  act(() => root.render(createElement(Probe, { out: ref })));
  return { answer: () => ref.current!, unmount: () => act(() => root.unmount()) };
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  streams.length = 0;
});
afterEach(() => {
  streams.length = 0;
});

describe("useAnswer", () => {
  it("aborts the answer being streamed when a new one starts, and ignores its late text", async () => {
    const { answer, unmount } = renderAnswer();
    let first!: Promise<StreamOutcome | null>;
    await act(async () => {
      first = answer().ask({ system: "s", user: "first question" });
    });
    act(() => streams[0]!.handlers.onText("first answer "));
    expect(answer().running).toBe(true);
    expect(answer().busy).toBeNull();

    // A second question (Ctrl+Enter) while the first answer streams.
    let second!: Promise<StreamOutcome | null>;
    await act(async () => {
      second = answer().ask({ system: "s", user: "second question" });
    });
    expect(streams).toHaveLength(2);
    expect(streams[0]!.signal.aborted).toBe(true);
    expect(streams[1]!.signal.aborted).toBe(false);

    // The first stream's late text and its end do not land in the second answer.
    act(() => streams[0]!.handlers.onText("late text"));
    act(() => streams[1]!.handlers.onText("second answer"));
    await act(async () => {
      streams[0]!.resolve({ messages: [], stop: "aborted" });
      await first;
    });
    expect(answer().busy).toBeNull();
    const last = answer().turns[answer().turns.length - 1]!;
    expect(last.display).toBe("second answer");
    expect(last.stop).toBeUndefined();
    expect(answer().running).toBe(true);

    await act(async () => {
      streams[1]!.resolve({ messages: [{ role: "assistant", content: "second answer" }], stop: "stop" });
      await second;
    });
    expect(answer().turns.at(-1)!.stop).toBe("stop");
    expect(answer().running).toBe(false);
    expect(answer().history.map((m) => m.content)).toEqual(["second question", "second answer"]);
    unmount();
  });

  it("sends nothing once the panel was left while the page was being read", async () => {
    const { answer, unmount } = renderAnswer();
    const { ask } = answer();
    unmount();
    void ask({ system: "s", user: "the page" });
    expect(streams).toHaveLength(0);
  });
});
