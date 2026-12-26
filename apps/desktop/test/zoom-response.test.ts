/** @vitest-environment jsdom */
/**
 * A late refusal must not re-stamp text over a newer taken size: only the newest
 * apply may touch the page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyDesktopTextSize } from "../src/text-zoom.js";

const { setNativeTextSize } = vi.hoisted(() => ({ setNativeTextSize: vi.fn() }));
vi.mock("../src/native.js", async () => ({
  ...(await vi.importActual<typeof import("../src/native.js")>("../src/native.js")),
  setNativeTextSize,
}));

type Deferred = {
  promise: Promise<boolean>;
  resolve: (took: boolean) => void;
};

function deferred(): Deferred {
  let resolve!: (took: boolean) => void;
  const promise = new Promise<boolean>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const ui = (): string => document.documentElement.style.getPropertyValue("--ui-zoom");

beforeEach(() => {
  document.documentElement.removeAttribute("style");
  setNativeTextSize.mockReset();
});
afterEach(() => document.documentElement.removeAttribute("style"));

describe("a late fallback must not scale text a second time", () => {
  it("an older refused size does not stamp after a newer taken one", async () => {
    const old = deferred();
    const newer = deferred();
    setNativeTextSize.mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise);

    const first = applyDesktopTextSize(125);
    const second = applyDesktopTextSize(150);
    await Promise.resolve();
    newer.resolve(true);
    await second;
    old.resolve(false);
    await first;

    expect(ui()).toBe("");
  });

  it("the latest fallback stays when an older one succeeds after", async () => {
    const old = deferred();
    const newer = deferred();
    setNativeTextSize.mockReturnValueOnce(old.promise).mockReturnValueOnce(newer.promise);

    const first = applyDesktopTextSize(110);
    const second = applyDesktopTextSize(125);
    await Promise.resolve();
    newer.resolve(false);
    await second;
    old.resolve(true);
    await first;

    expect(ui()).toBe("1.25");
  });
});