import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { SEQUENCE_MS } from "@ohmail/app-logic/keys";
import { PLACES } from "./words.js";

type Place = (typeof PLACES)[number];

/**
 * The place a press names, by the Screener's own keys: one letter, or `s` and then a letter, which waits as long as
 * every key in two steps does. "first" is that `s`; undefined is a key this page does not know.
 */
export function usePlaceKey(
  senderAddress?: string,
  mailboxId?: string,
): (event: KeyboardEvent) => Place | "first" | undefined {
  const armed = useRef<number | null>(null);
  /* Losing the focus ends the prefix: a click out and back sends no intervening keydown. Captured, so a blur inside
     the decision counts too. A window blur and a pointer press end it too, as the main keymap's do. A handover to
     another sender or mailbox ends it too, before its first keydown lands: the pending s belongs to what came
     before it. */
  useLayoutEffect(() => {
    const cleared = (): void => {
      armed.current = null;
    };
    cleared();
    globalThis.addEventListener("focusout", cleared, true);
    globalThis.addEventListener("blur", cleared);
    globalThis.addEventListener("pointerdown", cleared, true);
    return () => {
      globalThis.removeEventListener("focusout", cleared, true);
      globalThis.removeEventListener("blur", cleared);
      globalThis.removeEventListener("pointerdown", cleared, true);
    };
  }, [senderAddress, mailboxId]);
  return (event) => {
    const since = armed.current;
    const key = event.key.toLowerCase();
    /* No Alt, Ctrl, Meta or Shift, no composition, no IME path — as chordMatches reads a plain letter. */
    const plain =
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229;
    /* A held s repeats without ending or extending the prefix; anything else ends it. */
    if (event.repeat && plain && key === "s") return undefined;
    armed.current = null;
    if (!plain || event.repeat) return undefined;
    const now = Date.now();
    // A clock that went backwards is not in time; the letter stays on its own.
    const second = since !== null && now - since >= 0 && now - since < SEQUENCE_MS;
    const pressed = second ? `s ${key}` : key;
    if (pressed === "s") armed.current = now;
    const place = pressed === "s" ? "first" : PLACES.find((entry) => entry.key === pressed);
    if (place !== undefined) event.preventDefault();
    return place;
  };
}
