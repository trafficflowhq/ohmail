/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { browserClipboard } from "@ohmail/app/host/browser";

/** A window whose navigator holds this clipboard. */
const windowWith = (clipboard: Partial<Clipboard> | undefined): Window =>
  ({ navigator: { clipboard } }) as unknown as Window;

/** A window whose navigator getter itself throws. */
const windowWithThrowingNavigator = (): Window => {
  const win = {};
  Object.defineProperty(win, "navigator", {
    get() {
      throw new Error("navigator gone");
    },
  });
  return win as unknown as Window;
};

describe("a copy through a window whose clipboard is gone", () => {
  it("a navigator whose clipboard getter throws resolves false, not a rejection", async () => {
    const win = windowWith(undefined);
    Object.defineProperty(win.navigator, "clipboard", {
      get() {
        throw new Error("clipboard gone");
      },
    });
    await expect(browserClipboard(win)("XyZ@Example.invalid")).resolves.toBe(false);
  });

  it("a window whose navigator getter throws resolves false, not a rejection", async () => {
    await expect(browserClipboard(windowWithThrowingNavigator())("XyZ@Example.invalid")).resolves.toBe(false);
  });

  it("an absent clipboard resolves false", async () => {
    await expect(browserClipboard(windowWith(undefined))("XyZ@Example.invalid")).resolves.toBe(false);
  });

  it("a write that throws synchronously resolves false", async () => {
    const broken = windowWith({
      writeText: () => {
        throw new Error("write broke");
      },
    });
    await expect(browserClipboard(broken)("XyZ@Example.invalid")).resolves.toBe(false);
  });

  it("a successful write takes the exact mixed-case text once and resolves true", async () => {
    const written: string[] = [];
    const ok = windowWith({ writeText: async (text: string) => void written.push(text) });
    await expect(browserClipboard(ok)("XyZ@Example.invalid")).resolves.toBe(true);
    expect(written).toEqual(["XyZ@Example.invalid"]);
  });
});
