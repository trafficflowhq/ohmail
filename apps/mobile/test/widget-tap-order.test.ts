import { describe, expect, it, vi } from "vitest";
import { makeMailWidgetOpener } from "../web/src/mail-widget";

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("a widget tap pushes only its own newest answer", () => {
  it("keeps the later tap when an older lookup finishes late", async () => {
    const first = deferred<string | undefined>();
    const second = deferred<string | undefined>();
    const resolve = vi.fn((generation: string, action: string) =>
      generation === "r0" ? first.promise : second.promise);
    const push = vi.fn();
    const opener = makeMailWidgetOpener(resolve, push);
    const older = opener("r0", "r0");
    const newer = opener("a1", "a1");
    second.resolve("b");
    await newer;
    first.resolve("a");
    await older;
    expect(push.mock.calls.map(([fragment]) => fragment)).toEqual(["#/later/m/b"]);
  });

  it("pushes the letter tap and stays quiet for a missing letter", async () => {
    const waiting = deferred<string | undefined>();
    const resolve = vi.fn()
      .mockResolvedValueOnce("a")
      .mockReturnValueOnce(waiting.promise);
    const push = vi.fn();
    const opener = makeMailWidgetOpener(resolve, push);
    await opener("r0", "r0");
    const newer = opener("a1", "a1");
    waiting.resolve(undefined);
    await newer;
    expect(push.mock.calls.map(([fragment]) => fragment)).toEqual(["#/ohbox/m/a"]);
  });

  it("leaves the push spy untouched when the lookup rejects", async () => {
    const push = vi.fn();
    const resolve = vi.fn().mockRejectedValue(new Error("gone"));
    const opener = makeMailWidgetOpener(resolve, push);
    await opener("r0", "r0");
    expect(push).not.toHaveBeenCalled();
  });
});