/** Native scroll gestures, including keys and input from a letter's own document. */
import { cssPoint } from "../geometry/index.js";
import { isTypingTarget, KEY_WRITING } from "../keys/keymap.js";
import type { StreamHand, StreamReadRule } from "./read-rule.js";

/** The keys that are a hand on the stream. Arrows, `j` and `k` are not: they move the selection. */
const HAND_KEYS = new Set([" ", "PageDown", "PageUp"]);
/** A key that carries the scroller to an end: End, Home, Ctrl or Cmd with an arrow. */
function jumpsToAnEnd(e: KeyboardEvent): boolean {
  const arrow = e.key === "ArrowDown" || e.key === "ArrowUp";
  return e.key === "End" || e.key === "Home" || ((e.metaKey || e.ctrlKey) && arrow);
}
/** The key came from a field or from inside a writing surface: its controls own the key, not a stream. */
export function streamWritingTarget(target: EventTarget | null): boolean {
  return (
    isTypingTarget(target) ||
    Boolean(
      (target as Element | null)?.closest?.(
        `[${KEY_WRITING}], input, textarea, select, [contenteditable]:not([contenteditable="false"])`,
      ),
    )
  );
}
/**
 * What one key event asks of a stream: an end jump, a page hand, or nothing.
 * Nothing also for an input method's key (composing, its key code), a typing or writing
 * target, and Space on a button or a disclosure's summary (their press or opening, not a scroll
 * gesture). Alt with any key is the browser's own shortcut. Ctrl or Meta with Space or a page key
 * is the browser's own shortcut too, not a hand on the stream.
 */
export function streamKeyIntent(e: KeyboardEvent): "end" | "page" | null {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey) return null;
  if (streamWritingTarget(e.target)) return null;
  if (e.key === " " && (e.target as Element | null)?.closest?.("button, details > summary")) return null;
  if (jumpsToAnEnd(e)) return "end";
  if (!HAND_KEYS.has(e.key)) return null;
  return e.ctrlKey || e.metaKey ? null : "page";
}
/** A finger drawn this far, and more up or down than sideways, is a hand on a stream that fits whole. */
const TOUCH_SLOP_PX = 10;

/** Hears one finger's travel up or down, past a tap's drift. `upright`: it went further up or down than sideways. */
export function listenStreamTouch(
  el: HTMLElement,
  move: (upright: boolean) => void,
  down?: () => void,
  up?: () => void,
) {
  let touchFrom: { x: number; y: number } | null = null;
  const onTouchStart = (e: TouchEvent): void => {
    const t = e.touches[0];
    /* Only a lone finger can carry a card; a second finger on the screen is a pinch, not a hand. */
    touchFrom = e.touches.length === 1 && t ? cssPoint(t) : null;
    down?.();
  };
  const onTouchMove = (e: TouchEvent): void => {
    if (e.touches.length !== 1) {
      touchFrom = null;
      return;
    }
    if (e.defaultPrevented) return;
    const t = e.touches[0];
    if (!t) return;
    if (!touchFrom) {
      // One finger is left of two: the scroll goes on from where it stands now.
      touchFrom = cssPoint(t);
      return;
    }
    /* The finger's travel in CSS px, as the slop is: under the Text size a viewport read is off by its zoom. */
    const at = cssPoint(t);
    const dy = Math.abs(at.y - touchFrom.y);
    /* A tap with a few px of drift stays a tap: only real travel puts a hand on the stream. */
    if (dy > TOUCH_SLOP_PX) move(dy > Math.abs(at.x - touchFrom.x));
  };
  const onTouchEnd = (): void => {
    touchFrom = null;
    up?.();
  };
  el.addEventListener("touchstart", onTouchStart, { passive: true });
  el.addEventListener("touchmove", onTouchMove, { passive: true });
  el.addEventListener("touchend", onTouchEnd, { passive: true });
  el.addEventListener("touchcancel", onTouchEnd, { passive: true });
  return () => {
    el.removeEventListener("touchstart", onTouchStart);
    el.removeEventListener("touchmove", onTouchMove);
    el.removeEventListener("touchend", onTouchEnd);
    el.removeEventListener("touchcancel", onTouchEnd);
  };
}

export function listenToTouch(
  el: HTMLElement,
  rule: StreamReadRule,
  now: () => number,
  still: (by: StreamHand) => void,
  countHand: () => void,
) {
  return listenStreamTouch(
    el,
    (upright) => {
      if (!upright) return;
      rule.hand("touch", now(), true);
      still("touch");
    },
    () => {
      countHand();
      rule.touchDown(now());
    },
    () => {
      rule.touchUp(now());
    },
  );
}

export function listenToKeys(
  el: HTMLElement,
  rule: StreamReadRule,
  now: () => number,
  startFlight: (insideLetter: boolean) => void,
  still: (by: StreamHand) => void,
  onWheel: (event: WheelEvent) => void,
  onLetterEnter: () => void,
  countHand: () => void,
) {
  const onKey = (e: KeyboardEvent): void => {
    const intent = streamKeyIntent(e);
    if (!intent) return;
    if (intent === "end") {
      /* A scroll key drives the leave, and its scroll is no hand's: nothing it carries past is read. */
      countHand();
      startFlight((e.target as Node | null)?.ownerDocument !== el.ownerDocument);
      rule.scrollKey(now());
      return;
    }
    countHand();
    rule.hand("key", now());
    still("key");
  };
  const doc = el.ownerDocument;
  const win = doc.defaultView;
  let pressedHere = false;
  const onPress = (e: PointerEvent): void => {
    pressedHere = e.target instanceof Node && el.contains(e.target);
  };
  /* A press gives the claim; focus moving to something outside the stream takes it back. */
  const onAwayFocus = (e: FocusEvent): void => {
    const target = e.target;
    if (
      target instanceof Node &&
      !el.contains(target) &&
      target !== doc.body &&
      target !== doc.documentElement
    ) {
      pressedHere = false;
    }
  };
  const onFreeKey = (e: KeyboardEvent): void => {
    if (pressedHere && (e.target === doc.body || e.target === doc.documentElement)) onKey(e);
  };
  const letters = new Map<HTMLIFrameElement, () => void>();
  const listenLetter = (frame: HTMLIFrameElement): void => {
    letters.get(frame)?.();
    letters.delete(frame);
    const letter = frame.contentDocument;
    if (!letter) return;
    // Some WebKit sandboxes expose a document but never call a listener inside it.
    const probe = "stream-input-probe";
    let hears = false;
    const heard = (): void => {
      hears = true;
    };
    try {
      letter.addEventListener(probe, heard);
      letter.dispatchEvent(new Event(probe));
      letter.removeEventListener(probe, heard);
    } catch {
      return;
    }
    if (!hears) return;
    letter.addEventListener("keydown", onKey);
    letter.addEventListener("wheel", onWheel, { passive: true });
    letter.addEventListener("pointerdown", onLetterEnter, { passive: true });
    letters.set(frame, () => {
      letter.removeEventListener("keydown", onKey);
      letter.removeEventListener("wheel", onWheel);
      letter.removeEventListener("pointerdown", onLetterEnter);
    });
  };
  const onLetterLoad = (e: Event): void => {
    if (e.target instanceof HTMLIFrameElement) listenLetter(e.target);
  };
  const removal =
    typeof MutationObserver !== "undefined"
      ? new MutationObserver(() => {
          for (const [frame, stop] of letters) {
            if (el.contains(frame)) continue;
            stop();
            letters.delete(frame);
          }
        })
      : null;
  removal?.observe(el, { subtree: true, childList: true });
  for (const frame of el.querySelectorAll("iframe")) listenLetter(frame);
  el.addEventListener("load", onLetterLoad, true);
  el.addEventListener("keydown", onKey);
  doc.addEventListener("pointerdown", onPress, true);
  doc.addEventListener("focusin", onAwayFocus, true);
  win?.addEventListener("keydown", onFreeKey);
  return {
    isolatedLetterFocused(): boolean {
      const focused = doc.activeElement;
      return focused instanceof HTMLIFrameElement && el.contains(focused) && !letters.has(focused);
    },
    stop(): void {
      el.removeEventListener("load", onLetterLoad, true);
      el.removeEventListener("keydown", onKey);
      removal?.disconnect();
      for (const stop of letters.values()) stop();
      doc.removeEventListener("pointerdown", onPress, true);
      doc.removeEventListener("focusin", onAwayFocus, true);
      win?.removeEventListener("keydown", onFreeKey);
    },
  };
}
