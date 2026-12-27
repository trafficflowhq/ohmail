/** The read behind an entry's line: one at a time, again on return to the window, on a change and after a failure. */
import { useEffect } from "react";
import { useStableCallback } from "@ohmail/app-logic/press/stable-callback";
import { useFrameElement } from "../frame/FrameRoot.js";

/** Focus and visibility come together: one return is one read. */
const ONE_RETURN_MS = 1_000;
const AFTER_FAILURE_MS = 20_000;
const FAILURES = 3;

/**
 * Reads while `owner` stands. `read` answers with what keeps the answer, called only while that owner still stands,
 * and rejects where there was none. A change heard during a read is read once that read has ended.
 */
export function useStandingRead(
  owner: string | null,
  read: (owner: string) => Promise<() => void>,
  watch?: (changed: () => void) => () => void,
): void {
  const frame = useFrameElement();
  const reading = useStableCallback(read);
  useEffect(() => {
    if (owner === null) return;
    const doc = frame?.current?.ownerDocument;
    let stands = true;
    let busy = false;
    let changed = false;
    let failures = 0;
    let returned = -ONE_RETURN_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ended = (keep: (() => void) | null) => {
      if (!stands) return;
      busy = false;
      keep?.();
      failures = keep ? 0 : failures + 1;
      if (changed) ask();
      else if (!keep && failures <= FAILURES) timer = setTimeout(ask, AFTER_FAILURE_MS);
    };
    const ask = () => {
      clearTimeout(timer);
      changed = busy;
      if (busy) return;
      busy = true;
      void reading(owner).then(ended, () => ended(null));
    };
    const back = () => {
      const now = performance.now();
      if (busy || doc?.hidden || now - returned < ONE_RETURN_MS) return;
      returned = now;
      ask();
    };
    ask();
    const stop = watch?.(ask);
    doc?.defaultView?.addEventListener("focus", back);
    doc?.addEventListener("visibilitychange", back);
    return () => {
      stands = false;
      clearTimeout(timer);
      stop?.();
      doc?.defaultView?.removeEventListener("focus", back);
      doc?.removeEventListener("visibilitychange", back);
    };
  }, [owner, watch, frame, reading]);
}
