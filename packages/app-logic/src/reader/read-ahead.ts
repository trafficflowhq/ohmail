"use client";

/**
 * WHEN THE FILES OF A LETTER ARE LOADED BEFORE ANYBODY ASKS: once a person has rested on it, in a window they look at,
 * over a line that is there and that the device does not ask to spare, for the account the window is confirmed for.
 * What is loaded, how much and in which order is the engine's (`readAhead`); a press never waits for any of this.
 */
import { useCallback, useContext, useEffect, useMemo, useRef } from "react";
import type { AheadPass, OhmailEngine } from "@ohmail/client-engine";
import {
  browserOnlineNow,
  dataSavedNow,
  NetworkContext,
  subscribeBrowserNetwork,
  subscribeDataSaving,
} from "../session/browser-online.js";

/** A walk through the list with the arrow keys passes a letter sooner than this. */
export const READ_AHEAD_DWELL_MS = 400;

const page = (): Document | undefined => (globalThis as { document?: Document }).document;

/**
 * `mayRead` absent: this window loads nothing ahead. The answer is one letter's interest: held while the letter is the
 * one being read, its return ends it. Two panes showing the same letter hold one interest.
 */
export function useReadAhead(
  engine: OhmailEngine,
  mayRead: (() => boolean) | undefined,
  read: (messageId: string, ...file: Parameters<AheadPass["read"]>) => Promise<void>,
): ((messageId: string) => () => void) | undefined {
  const network = useContext(NetworkContext);
  const now = useRef({ mayRead, network, read });
  useEffect(() => {
    now.current = { mayRead, network, read };
  }, [mayRead, network, read]);
  const armed = mayRead !== undefined;

  useEffect(() => {
    if (!armed) return;
    const changed = (): void => engine.recheckAhead();
    const stops = [(network?.subscribe ?? subscribeBrowserNetwork)(changed), subscribeDataSaving(changed)];
    const shown = page();
    shown?.addEventListener("visibilitychange", changed);
    return () => {
      for (const stop of stops) stop();
      shown?.removeEventListener("visibilitychange", changed);
    };
  }, [armed, engine, network]);

  const interest = useRef({ messageId: "", panes: 0 });
  const readAhead = useCallback(
    (messageId: string): (() => void) => {
      let begun = false;
      const rested = setTimeout(() => {
        begun = true;
        if (interest.current.messageId === messageId && interest.current.panes > 0) {
          interest.current.panes += 1;
          return;
        }
        interest.current = { messageId, panes: 1 };
        engine.readAhead({
          messageId,
          may: () => {
            const { mayRead: account, network: line } = now.current;
            return (
              account?.() === true &&
              (line?.read ?? browserOnlineNow)() &&
              !dataSavedNow() &&
              page()?.visibilityState !== "hidden"
            );
          },
          read: (...file) => now.current.read(messageId, ...file),
        });
      }, READ_AHEAD_DWELL_MS);
      return () => {
        clearTimeout(rested);
        if (!begun || interest.current.messageId !== messageId) return;
        interest.current.panes -= 1;
        if (interest.current.panes === 0) engine.readAhead(null);
      };
    },
    [engine],
  );
  return useMemo(() => (armed ? readAhead : undefined), [armed, readAhead]);
}
