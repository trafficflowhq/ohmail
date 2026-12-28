import { sharedWake } from "@ohmail/app-logic/session/shared-wake";
import { changeWait } from "@ohmail/app-logic/session/change-wait";
import { sessionFetch } from "@ohmail/app-logic/session/session-truth";
import type { WakeStreamLike } from "@ohmail/app-logic/session/sync-scheduler";
import { firstReceipt } from "./bootstrap-answer";
import { serverHello, type ServerHello } from "./hello";
import { jarMark, resumeSession } from "./session-refresh";
import { listenSignedOut, readSessionFamily } from "./signed-out-signal";

type Wake = () => WakeStreamLike;

export function browserWake(
  stream: Wake, features: ServerHello["features"] | undefined, owner: string | null, alwaysVisible: boolean,
  readOwner: () => string | null, stored?: () => string, handshake = new AbortController().signal,
): Wake | null {
  const base = process.env.NEXT_PUBLIC_API_BASE;
  let holdMs = features?.syncWaitMaxMs;
  const family = features?.syncWaitShared || holdMs ? readSessionFamily() : null;
  const holds = () => !!owner && owner === readOwner() && family === readSessionFamily();
  let disableSharing: (() => void) | undefined;
  let real = stream;
  if (features?.sse === false) {
    if (!base || features.syncWait !== true) return null;
    real = () => {
      // A queued tab may never own a real wait. Consume only after the lock grant.
      const receipt = features.bootstrap === 1 && stored ? firstReceipt(owner, stored) : undefined;
      let staleJar = "";
      return changeWait(async (path, init) => {
        if (holdMs) staleJar = jarMark();
        return sessionFetch(base + path, init, owner);
      }, undefined, false, receipt?.seq, {
        receivedAt: receipt?.receivedAt,
        // An older API has neither word. Never turn an option on mid-session.
        // Only a fully read body counts: a truncated reply must not settle the cap.
        accepted: (headers) => {
          if (holdMs) {
            const cap = Number(headers.get("x-ohmail-wait-ms"));
            holdMs = cap > 24_000 ? Math.min(holdMs, cap) : undefined;
          }
          if (disableSharing && headers.get("x-ohmail-wait-shared") !== "1") disableSharing();
        },
        get holdMs() { return holdMs; },
        online: () => navigator.onLine !== false,
        renew: async () => (await resumeSession({
          staleJar, expectedAccount: owner ?? undefined, expectedFamily: family ?? undefined, mayProceed: holds,
        })) === "resumed",
      });
    };
  } else if (features?.syncWaitShared && !alwaysVisible) {
    real = () => {
      const source = stream();
      // EventSource hides response headers. Recheck the handshake on each stream cycle.
      source.addEventListener("ready", () => {
        if (disableSharing) void serverHello({ signal: handshake }).then((hello) => {
          if (hello && !hello.features?.syncWaitShared) disableSharing?.();
        });
      });
      return source;
    };
  }
  if (features?.syncWaitShared !== true || !owner || !family || alwaysVisible) return real;
  return sharedWake(real, {
    owner, family, visibility: document, window, holds, locks: () => navigator.locks,
    watchSharing(stop) {
      disableSharing = stop;
      return () => { if (disableSharing === stop) disableSharing = undefined; };
    },
    signedOut: (stop) => listenSignedOut(owner, stop),
  });
}
