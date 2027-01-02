/**
 * THE LAST LETTERS TYPED BELONG TO WHAT IS SENT. While the app is behind with the typing, the engine of the desktop
 * apps and of Safari hands a mouse press over before the keys still waiting: Send read a text without its end, and the
 * keys then acted on the list. A press on a button that sends, made right after typing, leaves the keyboard in the
 * text and goes on once the keys typed before it are in. Every event carries the time it was made at, so a key typed
 * after the press is told from one that waited: the press goes on ahead of it. Keys keep their order among themselves,
 * so none from before the press comes after that one. Whoever had stopped typing waits for nothing.
 */
import { useEffect, type RefObject } from "react";

const SENDS = '[data-id="send"], [data-sends]';
const SENDS_AND_DONE = '[data-id="send_done"]';
/** Its press sends nothing and says why. */
const REFUSED = '[aria-disabled="true"], [data-sends="refused"]';
/** A press this soon after a key may have overtaken others. */
const RIGHT_AFTER_MS = 400;
/** Looked at this often. Two looks without a key from before the press end the wait: half a sentence is never sent. */
const LOOK_MS = 60;

/** Keep the last letters of what is written inside `root`; answers how to stop. */
export function keepLastLetters(root: HTMLElement): () => void {
  const doc = root.ownerDocument;
  let keys = 0;
  let last = -Infinity;
  let held: { readonly press: MouseEvent; readonly button: HTMLElement } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let goingOn = false;

  const sendOf = (event: MouseEvent): HTMLElement | null => {
    if (event.button !== 0 || !root.contains(doc.activeElement)) return null;
    return (event.target as Element | null)?.closest?.<HTMLElement>(`${SENDS}, ${SENDS_AND_DONE}`) ?? null;
  };
  /** The button pressed, or the one that took its place: Send moves between the text and the bar with the width. */
  const standing = (button: HTMLElement): HTMLElement | null => {
    if (button.isConnected) return button;
    const all = [
      ...doc.querySelectorAll<HTMLElement>(button.matches(SENDS_AND_DONE) ? SENDS_AND_DONE : SENDS),
    ];
    const own = all.filter((other) => root.contains(other));
    const [only, ...more] = own.length > 0 ? own : all;
    return more.length === 0 ? (only ?? null) : null;
  };
  /** The press as it was made, its click count included: a second click still counts as one. */
  const goOn = (): void => {
    clearTimeout(timer);
    const now = held;
    held = null;
    const button = now === null ? null : standing(now.button);
    if (now === null || button === null) return;
    const { detail, clientX, clientY, screenX, screenY, ctrlKey, shiftKey, altKey, metaKey } = now.press;
    const same = { detail, clientX, clientY, screenX, screenY, ctrlKey, shiftKey, altKey, metaKey };
    goingOn = true;
    try {
      button.dispatchEvent(
        new MouseEvent("click", {
          ...same,
          bubbles: true,
          cancelable: true,
          composed: true,
        }),
      );
    } finally {
      goingOn = false;
    }
  };
  const onKey = (event: KeyboardEvent): void => {
    if (held !== null && event.timeStamp > held.press.timeStamp) goOn();
    keys += 1;
    last = Date.now();
  };
  const onDown = (event: MouseEvent): void => {
    // The keyboard stays in the text: the keys still to come belong there.
    if (sendOf(event) !== null && (held !== null || Date.now() - last <= RIGHT_AFTER_MS))
      event.preventDefault();
  };
  const onClick = (event: MouseEvent): void => {
    const button = sendOf(event);
    // A press by the keyboard came in its turn, behind the letters.
    if (goingOn || button === null || event.detail === 0) return;
    // Refused as it was pressed: said at once, and what is written afterwards does not go out by itself.
    if (held === null && button.matches(REFUSED)) return;
    if (held === null && Date.now() - last > RIGHT_AFTER_MS) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (held !== null) return;
    held = { press: event, button };
    let seen = keys;
    let calm = 0;
    const look = (): void => {
      calm = keys === seen ? calm + 1 : 0;
      seen = keys;
      if (calm < 2) timer = setTimeout(look, LOOK_MS);
      else goOn();
    };
    timer = setTimeout(look, LOOK_MS);
  };
  // Finish the held click before the composer hands its draft to the next page.
  const onPageHide = (event: PageTransitionEvent): void => {
    if (!event.persisted) goOn();
  };
  doc.defaultView?.addEventListener("pagehide", onPageHide, true);
  doc.addEventListener("keydown", onKey, true);
  doc.addEventListener("mousedown", onDown, true);
  doc.addEventListener("click", onClick, true);
  return () => {
    clearTimeout(timer);
    held = null;
    doc.defaultView?.removeEventListener("pagehide", onPageHide, true);
    doc.removeEventListener("keydown", onKey, true);
    doc.removeEventListener("mousedown", onDown, true);
    doc.removeEventListener("click", onClick, true);
  };
}

export function useLastLetters(sheet: RefObject<HTMLElement | null>): void {
  useEffect(() => (sheet.current === null ? undefined : keepLastLetters(sheet.current)), [sheet]);
}
