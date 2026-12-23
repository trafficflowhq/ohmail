/**
 * THE ACCOUNT'S STANDING ON THE PHONE, in the frame's notice slot: the day after a trial's end and a failed
 * payment, with the day ohmail organizes until, as the web's tab and the desktop window say it (the phone's old
 * screens said it above the list until the shared views replaced them).
 *
 * The phone states the fact and offers no way to a page where a plan is bought: this page cannot tell a store
 * build from a sideloaded one, so every phone is treated as a store build (App Store Review Guideline 3.1.1, and
 * Google Play's Payments policy in the same sense: no button, link or other call to action that leads to a
 * purchase outside the store).
 *
 * It asks the account once when the page mounts and again when the app comes back to the front (native's own
 * signal, as the page's other panes hear it): on every such return while a notice stands, so that a payment
 * takes it down, and otherwise at most once in a quarter of an hour. A read that fails says nothing, and keeps
 * what the last one said.
 */
import { useEffect, useRef, useState } from "react";
import { QUIET_RETURN_MS, RETURN_DEBOUNCE_MS } from "@ohmail/app-logic/doors/wall-lift";
import { standingSaid, useStandingNotice, type AccountStanding, type FrameNotice } from "@ohmail/app/frame";
import type { WakeSignal } from "@ohmail/app/host";
import type { accountFetch } from "./account-fetch";

interface AccessAnswer {
  readonly metered?: boolean;
  readonly lifecycle?: AccountStanding | null;
}

/** The entry's `notice`: called by the frame in a part of its own, so it may use hooks. */
export function phoneStandingNotices(
  request: ReturnType<typeof accountFetch>, wake: WakeSignal,
): () => readonly FrameNotice[] {
  return function usePhoneStanding(): readonly FrameNotice[] {
    const [standing, setStanding] = useState<AccountStanding | null>(null);
    /** Whether a deadline stands now: what decides how soon a return asks again. */
    const stands = useRef(false);
    stands.current = standingSaid(standing) !== null;
    useEffect(() => {
      let abort: AbortController | null = null;
      let asked = 0;
      const read = (): void => {
        asked = Date.now();
        abort?.abort();
        const mine = abort = new AbortController();
        void request<AccessAnswer>("/account/access", "GET", undefined, mine.signal).then(
          (answer) => { if (!mine.signal.aborted) setStanding(answer?.metered === true ? answer.lifecycle ?? null : null); },
          () => { /* no answer: nothing new to say */ },
        );
      };
      read();
      const off = wake.subscribe((why) => {
        if (why !== "foreground") return;
        if (Date.now() - asked >= (stands.current ? RETURN_DEBOUNCE_MS : QUIET_RETURN_MS)) read();
      });
      return () => { abort?.abort(); off(); };
    }, []);
    const notice = useStandingNotice(standing, null);
    return notice === null ? [] : [notice];
  };
}
