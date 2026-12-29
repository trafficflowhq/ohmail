"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * LOAD IT NOW — the text of a letter emptied for space, read from the person's mail server for this
 * view (`GET /messages/:id/live-body`). The answer lives in view state only: never the engine's store,
 * never a mirror, gone when the reader moves on. The transport is the host's: the browser's Cloud
 * client, the desktop's bridge; a host with no wire offers no Load it now.
 */

export type LiveBodyRefusal = "gone" | "too_large" | "busy" | "unreachable" | "failed";

export type LiveBodyOutcome =
  | { kind: "loaded"; text: string; html: string | null }
  | { kind: "refused"; reason: LiveBodyRefusal };

export type LiveBodyWire = (messageId: string) => Promise<LiveBodyOutcome>;

export const liveBodyPath = (messageId: string): string => `/messages/${encodeURIComponent(messageId)}/live-body`;

/** The route's answer, narrowed: text is a string, html a string or nothing. */
export function liveBodyLoaded(raw: unknown): LiveBodyOutcome {
  const r = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  if (r === null || typeof r.text !== "string") return { kind: "refused", reason: "failed" };
  return { kind: "loaded", text: r.text, html: typeof r.html === "string" ? r.html : null };
}

/** The API's codes for a mail server that was reached and said no. */
const SERVER_ANSWERED: ReadonlySet<unknown> = new Set(["mail_server_busy", "mail_server_login_refused"]);

/** A refused read by its status (and the code the API names, on 424 and 429): gone, too large, throttled, unreachable. */
export function liveBodyRefused(status: number, code?: unknown): LiveBodyOutcome {
  const reason: LiveBodyRefusal = (() => {
    switch (status) {
      case 404:
      case 410:
        return "gone";
      case 413:
        return "too_large";
      // A mailbox whose connections are busy is a retry now, not the hourly limit: failed, not busy.
      case 429:
        return code === "mailbox_busy" ? "failed" : "busy";
      case 424:
        return SERVER_ANSWERED.has(code) ? "failed" : "unreachable";
      case 503:
      case 504:
      case 0:
        return "unreachable";
      default:
        return "failed";
    }
  })();
  return { kind: "refused", reason };
}

/** A wire over a `fetch`-shaped transport (the desktop's bridge). */
export function liveBodyVia(fetcher: (path: string) => Promise<Response>): LiveBodyWire {
  return async (messageId) => {
    let res: Response;
    try {
      res = await fetcher(liveBodyPath(messageId));
    } catch {
      return liveBodyRefused(0);
    }
    if (!res.ok) {
      if (res.status !== 424 && res.status !== 429) return liveBodyRefused(res.status);
      // The API names its refusals with a code on 424 and 429; read it, never its text.
      let code: unknown;
      try {
        const body = (await res.json()) as { error?: { code?: unknown } } | null;
        code = body?.error?.code;
      } catch {
        code = undefined;
      }
      return liveBodyRefused(res.status, code);
    }
    try {
      return liveBodyLoaded(await res.json());
    } catch {
      return liveBodyRefused(500);
    }
  };
}

export type LiveBodyState =
  | { state: "idle" } | { state: "loading" } | LiveBodyOutcome;

/** The load for one message, in view state: a new message starts idle, a late answer for another is dropped. */
export function useLiveBody(messageId: string, wire: LiveBodyWire | undefined): {
  live: LiveBodyState; load: (() => void) | null;
} {
  const [held, setHeld] = useState<{ id: string; ask: number; live: LiveBodyState }>(
    { id: messageId, ask: 0, live: { state: "idle" } });
  /* The newest ask. Leaving a message, or the wire going away, ends its ask: the answer is dropped, and
     coming back finds it idle again. A completed answer counts too: it does not wait for the load. */
  const newest = useRef(0);
  const hasWire = wire !== undefined;
  useEffect(() => () => { newest.current += 1; }, [messageId, hasWire]);
  const load = useCallback(() => {
    if (!wire) return;
    const id = messageId;
    const ask = (newest.current += 1);
    setHeld({ id, ask, live: { state: "loading" } });
    void wire(id).then((out) => {
      if (newest.current === ask) setHeld({ id, ask, live: out });
    }, () => {
      if (newest.current === ask) setHeld({ id, ask, live: { kind: "refused", reason: "failed" } });
    });
  }, [wire, messageId]);
  const mine = hasWire && held.id === messageId && held.ask === newest.current;
  const live = mine ? held.live : { state: "idle" as const };
  return { live, load: wire ? load : null };
}
