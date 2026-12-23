import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installErrorCapture, readErrors } from "../src/lib/page/errors";

describe("error capture in the page", () => {
  const original = console.error;
  const seen = vi.fn();
  beforeEach(() => {
    seen.mockClear();
    console.error = seen;
    installErrorCapture();
  });
  afterEach(() => {
    console.error = original;
    delete (window as unknown as { __devkitErrors?: unknown }).__devkitErrors;
  });
  const errors = () => readErrors().errors as { message: string; count: number }[];

  it("never makes the page's console.error throw", () => {
    const loop: Record<string, unknown> = Object.create(null);
    loop.self = loop;
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    expect(() => console.error("state", loop, proxy, undefined)).not.toThrow();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(errors()[0]!.message).toMatch(/^state \[value .*\] undefined$/);
  });

  it("counts a long message seen again instead of filling the list with it", () => {
    const long = "x".repeat(5000);
    for (let i = 0; i < 5; i++) console.error(long);
    expect(errors().map((e) => [e.message.length, e.count])).toEqual([[2000, 5]]);
  });
});
