import { useEffect, useMemo, useState } from "react";
import { isLifted, messagesByDateDesc, storeInstantOf } from "@ohmail/client-engine";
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
    const { engine, destination, before } = request;
    const page =
      destination === "history"
        ? engine.pageStore("all", { before, limit: 1 })
        : engine.listOlder("receipts", { startBelow: before, limit: 1 });
    void page.then((result) => {
      if (!live) return;
      const row = result.state === "ready" && result.items[0];
      setAnswer(row ? { request, row } : null);
    });
    return () => {
      live = false;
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
