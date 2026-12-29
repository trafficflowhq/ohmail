import { useEffect, useMemo, useState } from "react";
import {
  createSessionReask,
  isLifted,
  messagesByDateDesc,
  storeInstantOf,
  wireFailed,
} from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { atStamp, useDerivedVersion, useEngine } from "../engine/context.js";

// Pages sort by instant and then id. The minimum id skips every tie at the cutoff.
const FIRST_ID = "00000000-0000-0000-0000-000000000000";

/** History includes the whole mirror. The Receipts feed already includes its local receipts. */
export function useOlderDestination(
  destination: "history" | "receipts",
  oldest: EngineMessage | undefined,
  held: ReadonlySet<string>,
): boolean {
  const engine = useEngine();
  const derived = useDerivedVersion();
  const cutoff = oldest && storeInstantOf(oldest);
  const local = useMemo(() => {
    if (destination !== "history" || cutoff === undefined) return false;
    const rows = atStamp(derived, messagesByDateDesc(engine.read()));
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]!;
      if (!held.has(row.id)) return storeInstantOf(row) < cutoff;
    }
    return false;
  }, [destination, engine, derived, cutoff, held]);

  // A partial mirror does not establish that this particular view has older mail.
  const available =
    destination === "history" ? engine.storePagesAvailable?.() : engine.listOlderAvailable?.();
  const probe = !local && cutoff !== undefined && available && engine.storeCoverage?.().state !== "whole";
  const request = useMemo(() => {
    if (!probe || cutoff === undefined) return null;
    const before = { date: new Date(cutoff).toISOString(), id: FIRST_ID };
    return { engine, destination, before };
  }, [engine, destination, cutoff, probe]);
  const [answer, setAnswer] = useState<{ request: typeof request; row: EngineMessage } | null>(null);
  useEffect(() => {
    if (!request) return;
    let live = true;
    let failure: string | null = null;
    let settled = false;
    let heard: (() => void) | null = null;
    let attached = false;
    let stop: (() => void) | null = null;
    const notify = (): void => heard?.();
    const { engine, destination, before } = request;
    // A wire-failed page is asked again on each completed drain; any answer ends the wait.
    const ask = (): void => {
      failure = null;
      settled = false;
      notify();
      const page =
        destination === "history"
          ? engine.pageStore("all", { before, limit: 1 })
          : engine.listOlder("receipts", { startBelow: before, limit: 1 });
      void page.then((result) => {
        if (!live) return;
        const row = result.state === "ready" && result.items[0];
        if (result.state === "failed") {
          const cause = "errorClass" in result ? result.errorClass : result.code;
          if (wireFailed(cause)) failure = cause;
          else settled = true;
        } else {
          settled = true;
        }
        if (settled) {
          stop?.();
          stop = null;
        }
        notify();
        setAnswer(row ? { request, row } : null);
        // The re-ask rule is made once per request, so its cap spans consecutive failures.
        if (failure !== null && !attached) {
          attached = true;
          stop = createSessionReask(null, {
            subscribe: (cb) => {
              heard = cb;
              return () => {
                heard = null;
              };
            },
            cause: () => failure,
            answered: () => settled,
            reask: () => {
              if (live) ask();
            },
            drains: { completed: () => engine.drainsCompleted(), subscribe: (cb) => engine.subscribe(cb) },
          }).attach();
        }
      });
    };
    ask();
    return () => {
      live = false;
      stop?.();
      stop = null;
    };
  }, [request]);
  if (local) return true;
  if (cutoff === undefined || answer?.request !== request) return false;
  const row = engine.storePageRow(answer.row);
  return (
    !!row &&
    !held.has(row.id) &&
    storeInstantOf(row) < cutoff &&
    (destination === "history" || (!isLifted(row) && row.folder === oldest?.folder))
  );
}
