/**
 * THE CURSOR FIRST, IN A PAGE: how the Ohbox's list holds a selection back until the cursor's row is painted
 * (`@ohmail/app-logic/ohbox`'s staged cursor), and the keys that walk on with it or complete it first.
 *
 * A frame is painted after its animation frame's callbacks: the selection waits for one, then for the task after it.
 * A page that paints no frames (a hidden tab) still selects, a moment later. Under React's `act` (a test's render),
 * whose work runs inside the press, a selection follows in the press as it always did. So does a tap: under a finger
 * the row is covered, and the letter is what the tap waits for.
 */
import { useEffect, useMemo } from "react";
import { flushSync } from "react-dom";
import { isComposingKey } from "@ohmail/ui/base";
import type { CursorStaging, StagedCursor, Step } from "@ohmail/app-logic/ohbox";
import type { Page } from "./keyboard.js";

/** How long a selection waits for a frame a page does not paint (a hidden tab) before it follows anyway. */
const NO_FRAME_MS = 250;

/** The test renderer's own flag: its work runs inside each press, and so does a selection. */
const underAct = (): boolean =>
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT === true;

/** Whether the page's latest press began with a finger, per window: a mouse, a pen or a key since says it did not. */
const tapped = new WeakMap<Window, { finger: boolean }>();

/** The page's latest press, heard from the first ask on. */
function latestPress(win: Window): { readonly finger: boolean } {
  const heard = tapped.get(win);
  if (heard !== undefined) return heard;
  const press = { finger: false };
  win.addEventListener("pointerdown", (event) => (press.finger = event.pointerType === "touch"), true);
  win.addEventListener("keydown", () => (press.finger = false), true);
  tapped.set(win, press);
  return press;
}

/** The staging of a page's window: after the next painted frame, and at once inside a press that needs it or a tap. */
export function pageStaging(win: Window): CursorStaging {
  const press = latestPress(win);
  return {
    afterPaint(run) {
      if (press.finger) {
        run();
        return () => {};
      }
      let done = false;
      const go = () => {
        if (done) return;
        done = true;
        win.clearTimeout(late);
        run();
      };
      const late = win.setTimeout(go, NO_FRAME_MS);
      const frame = win.requestAnimationFrame(() => {
        /* The frame's callbacks run before its paint; the task posted from one runs after it. */
        const channel = new (win as Window & typeof globalThis).MessageChannel();
        channel.port1.onmessage = go;
        channel.port2.postMessage(null);
      });
      return () => {
        done = true;
        win.clearTimeout(late);
        win.cancelAnimationFrame(frame);
      };
    },
    after(ms, run) {
      const timer = win.setTimeout(run, ms);
      return () => win.clearTimeout(timer);
    },
    now: (run) => flushSync(run),
  };
}

/** The staging the Ohbox's list is handed in this page: none under `act`, or before the page stands. */
export function useCursorStaging(page: Page): CursorStaging | null {
  /* The page's presses are heard from the list's first frame on, so its first tap is known for one. */
  useEffect(() => {
    const win = page()?.defaultView;
    if (win) latestPress(win);
  }, [page]);
  return useMemo<CursorStaging | null>(() => {
    if (underAct()) return null;
    let made: CursorStaging | null = null;
    const host = (): CursorStaging | null => {
      if (made) return made;
      const win = page()?.defaultView ?? null;
      made = win ? pageStaging(win) : null;
      return made;
    };
    return {
      afterPaint: (run) => host()?.afterPaint(run) ?? (run(), () => {}),
      after: (ms, run) => host()?.after(ms, run) ?? (run(), () => {}),
      now: (run) => (host() ? host()!.now(run) : run()),
    };
  }, [page]);
}

/** The walk's own keys, unmodified: down (`j`/`J`, ↓) and up (`k`/`K`, ↑); a capital is the same letter under Caps Lock. `null` while an input method composes. */
export function walkKey(event: KeyboardEvent): Step | null {
  if (isComposingKey(event)) return null;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 0;
  if (event.key === "ArrowDown" || event.key === "j" || event.key === "J") return 1;
  if (event.key === "ArrowUp" || event.key === "k" || event.key === "K") return -1;
  return 0;
}

/**
 * Every key and press the page hears, before anything acts on it: a step the same way walks on from the cursor, and
 * any other key or a press of the pointer first completes the selection the cursor is ahead of, so what it does
 * finds that letter selected.
 */
export function useStagedKeys(staged: StagedCursor, page: Page): void {
  useEffect(() => {
    const win = page()?.defaultView ?? null;
    if (win === null) return;
    const down = (event: KeyboardEvent) => {
      const step = walkKey(event);
      if (step === null) return;
      staged.key(step, event.repeat);
    };
    const up = (event: KeyboardEvent) => {
      const step = walkKey(event);
      if (step === 1 || step === -1) staged.rest();
    };
    const press = () => staged.key(0, false);
    win.addEventListener("keydown", down, true);
    win.addEventListener("keyup", up, true);
    win.addEventListener("pointerdown", press, true);
    return () => {
      win.removeEventListener("keydown", down, true);
      win.removeEventListener("keyup", up, true);
      win.removeEventListener("pointerdown", press, true);
    };
  }, [staged, page]);
}
