/** @vitest-environment jsdom */
/**
 * Keys from an input method must not force a letter open or raise the shortcut hints: a key that carries 229
 * finishes the candidate, not the control.
 */
import { useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { modGlyph } from "@ohmail/app-logic/keys";
import type { LayoutPlan, PaneProps, Route } from "../../src/frame/contract.js";
import { DeferredReading } from "../../src/frame/deferred-reading.js";
import { ShortcutHints } from "../../src/frame/keyboard/ShortcutHints.js";

vi.mock("../../src/frame/FrameRoot.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/frame/FrameRoot.js")>();
  return { ...real, useFrameElement: () => ({ current: document.body }) };
});

const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let prior: boolean | undefined;
beforeEach(() => {
  prior = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
});
afterEach(() => {
  env.IS_REACT_ACT_ENVIRONMENT = prior;
});

const PLAN = { device: "desktop", columns: 2 } as unknown as LayoutPlan;
const at = (open: string | null): Route => ({ place: "ohbox", sub: null, open, stage: null, words: {} });
function Reading({ route }: PaneProps): ReactNode {
  return <p data-testid="reading">{route.open ?? "nothing"}</p>;
}
let move: ((open: string | null) => void) | null = null;
function Columns({ first }: { first: string | null }) {
  const [route, setRoute] = useState(() => at(first));
  move = (open) => flushSync(() => setRoute(at(open)));
  return <DeferredReading pane={{ route, plan: PLAN, keysHere: true }} holds={false} Reading={Reading} />;
}
function host() {
  const el = document.body.appendChild(document.createElement("div"));
  const root: Root = createRoot(el);
  return { el, root };
}
function tap(target: EventTarget, init: KeyboardEventInit) {
  target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, ...init }));
}
const shown = () => document.querySelector('[data-testid="reading"]')?.textContent;
const held = () => document.querySelector(".fr-keyboard-cues")?.hasAttribute("data-held-shortcuts");
const modKey = modGlyph() === "⌘" ? "Meta" : "Control";

describe("keys from an input method", () => {
  it("keep the reading column on the letter it already shows, until a plain key acts", () => {
    const { el, root } = host();
    try {
      flushSync(() => root.render(<Columns first="a" />));
      flushSync(() => move?.("b"));
      expect(shown(), "the column still shows the letter it was drawn in").toBe("a");
      tap(document.body, { key: "m", code: "KeyM", keyCode: 229, isComposing: false });
      expect(shown(), "a candidate key was taken to open a letter").toBe("a");
      tap(document.body, { key: "m", code: "KeyM", keyCode: 77, isComposing: false });
      expect(shown(), "a plain key opens the letter at once").toBe("b");
    } finally {
      root.unmount();
      el.remove();
    }
  });

  it("keep the hints down through a candidate modifier hold, and up for a plain one", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { el, root } = host();
    try {
      flushSync(() => root.render(<ShortcutHints enabled />));
      tap(window, { key: modKey, code: modKey, keyCode: 229, isComposing: false });
      flushSync(() => vi.advanceTimersByTime(450));
      expect(held(), "a candidate hold raised the hints").toBe(false);
      window.dispatchEvent(new KeyboardEvent("keyup", { key: modKey, code: modKey }));
      tap(window, { key: modKey, code: modKey, keyCode: 0 });
      flushSync(() => vi.advanceTimersByTime(450));
      expect(held()).toBe(true);
    } finally {
      root.unmount();
      el.remove();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
