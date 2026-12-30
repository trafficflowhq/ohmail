/**
 * THE SECOND TAP OF A HURRIED PAIR. A press on a sender's card opens the next sender in the same place, so the second
 * tap lands on their button and would file them, whom nobody has looked at. For a moment after a press opened a sender
 * their card takes no other; a decision by key opens one without that, and anything else the person does ends it.
 */
import { useRef } from "react";

const SECOND_TAP_MS = 400;

export interface SecondTap {
  /** The next sender opened by itself. */
  readonly opened: (id: string) => void;
  /** A press on the card of `openId`: not taken where it is the second tap of the press that opened them. */
  readonly presses: <T extends unknown[]>(
    openId: string | null,
    act: (...given: T) => void,
  ) => (...given: T) => void;
  /** An act of the person's own: what they press after it is meant. A menu that closes on its press is none. */
  readonly acts: <T extends unknown[]>(act: (...given: T) => void) => (...given: T) => void;
}

export function useSecondTap(): SecondTap {
  const pressing = useRef(false);
  const last = useRef<{ id: string; at: number } | null>(null);
  return {
    opened: (id) => {
      last.current = pressing.current ? { id, at: performance.now() } : null;
    },
    presses:
      (openId, act) =>
      (...given) => {
        if (last.current?.id === openId && performance.now() - last.current.at < SECOND_TAP_MS) return;
        pressing.current = true;
        try {
          act(...given);
        } finally {
          pressing.current = false;
        }
      },
    acts:
      (act) =>
      (...given) => {
        last.current = null;
        act(...given);
      },
  };
}
