/**
 * ONE SAVE AT A TIME: a press while one is out starts nothing, and when the promise settles only the one still held
 * is heard. Unmounting, or a connection coming and going, drops the hold; the write itself is never cancelled.
 */
import { useLayoutEffect, useRef } from "react";

export function useSaveGate(connection: string) {
  const held = useRef<Promise<unknown> | null>(null);
  useLayoutEffect(
    () => () => {
      held.current = null;
    },
    [connection],
  );
  const settle = (attempt: Promise<unknown>) => {
    if (held.current !== attempt) return false;
    held.current = null;
    return true;
  };
  return {
    busy: () => held.current !== null,
    run(attempt: Promise<unknown>, done: () => void, fail: () => void) {
      held.current = attempt;
      attempt.then(
        () => {
          if (settle(attempt)) done();
        },
        () => {
          if (settle(attempt)) fail();
        },
      );
    },
  };
}
