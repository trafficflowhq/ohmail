import type { MessageDTO, SnapshotResponse, SyncResponse } from "@ohmail/wire";
import { syncService } from "@trafficflow/services/mail";

const LIVE_READ_INTERVAL_MS = 1000;
const LIVE_READ_TIMEOUT_MS = 2500;
const LIVE_READ_LIMIT = 48;

interface LiveArrivalOptions<Generation> {
  fetch: (route: "snapshot" | "changes", query: URLSearchParams, signal: AbortSignal) => Promise<Response>;
  fatal(error: unknown): boolean;
  leaving(): boolean;
  land(page: SyncResponse, generation: Generation): Promise<void>;
}

/**
 * Look beyond the opening snapshot while history is landing. The read overlaps the replay, but
 * inserts use the replay's own store turns. Only new message creates can land here. The normal
 * feed still owns every update, tombstone, dependent row and durable cursor.
 */
export function createLiveArrivalPeek<Generation>(options: LiveArrivalOptions<Generation>) {
  let since: string | undefined;
  let pending = false;
  let disabled = false;
  let wakeHistory: (() => void) | undefined;
  let nextRead = performance.now() + LIVE_READ_INTERVAL_MS;
  let ready: SyncResponse | undefined;
  let refusal: { error: unknown } | undefined;

  const anchor = ({ asOfSeq, storeGeneration }: SnapshotResponse) => {
    if (since !== undefined || !Number.isSafeInteger(asOfSeq) || asOfSeq < 0) return;
    since = syncService.encodeCursor(BigInt(asOfSeq), storeGeneration);
  };

  const read = async () => {
    const signal = AbortSignal.timeout(LIVE_READ_TIMEOUT_MS);
    if (since === undefined) {
      const response = await options.fetch(
        "snapshot",
        new URLSearchParams({ limit: String(LIVE_READ_LIMIT) }),
        signal,
      );
      if (response.status === 404) disabled = true;
      if (!response.ok) return;
      const snapshot = (await response.json()) as SnapshotResponse;
      anchor(snapshot);
      if (since !== undefined && Array.isArray(snapshot.changes)) {
        ready = {
          cursor: since,
          hasMore: false,
          serverTime: new Date().toISOString(),
          changes: { creates: snapshot.changes, updates: [], moves: [], deletes: [] },
        };
      }
      return;
    }
    const query = new URLSearchParams({ since, limit: String(LIVE_READ_LIMIT), types: "message", peek: "1" });
    const response = await options.fetch("changes", query, signal);
    if (response.status === 410) since = undefined;
    if (response.status === 404) disabled = true;
    if (response.ok) ready = (await response.json()) as SyncResponse;
  };

  const turn = async (generation: Generation, replayCursor: string): Promise<void> => {
    if (options.leaving() || disabled) return;
    if (refusal) throw refusal.error;
    if (ready) {
      const page = ready;
      ready = undefined;
      try {
        const { creates, deletes } = page.changes;
        const newerThan = replayCursor === "0" ? 0n : syncService.decodeCursor(replayCursor).seq;
        // Hosted creates carry the current message DTO, including any later read or move.
        const tombstones = new Set(deletes.filter(({ type }) => type === "message").map(({ id }) => id));
        const arrivals = creates.filter((row) => {
          const letter = row.entity as MessageDTO | undefined;
          return (
            row.type === "message" &&
            row.op === "create" &&
            row.seq > newerThan &&
            !tombstones.has(row.id) &&
            letter?.id === row.id &&
            letter.triage == null
          );
        });
        if (arrivals.length > 0) {
          await options.land(
            {
              ...page,
              changes: { creates: arrivals, updates: [], moves: [], deletes: [] },
            },
            generation,
          );
        }
        since = page.cursor;
      } catch (err) {
        if (options.fatal(err)) throw err;
        // The ordinary replay owns recovery from an unreadable peek or a refused insert.
      }
    }
    if (!pending && performance.now() >= nextRead) {
      pending = true;
      nextRead = performance.now() + LIVE_READ_INTERVAL_MS;
      void read()
        .catch((error: unknown) => {
          if (options.fatal(error)) refusal = { error };
        })
        .finally(() => {
          pending = false;
          wakeHistory?.();
        });
    }
  };

  // The history request can be waiting on the network. A completed peek can use the store in
  // that gap, with the same single writer as the turns that apply the history.
  const whileWaiting = async (history: Promise<Response>, generation: Generation, cursor: string) => {
    let finished = false;
    const answer = history.finally(() => {
      finished = true;
      wakeHistory?.();
    });
    void answer.catch(() => {
      /* The ordinary replay reads the answer or leaves at a peek refusal. */
    });
    try {
      while (!finished && !options.leaving() && !disabled) {
        await turn(generation, cursor);
        if (finished || options.leaving() || disabled) break;
        if (ready || refusal) continue;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, LIVE_READ_INTERVAL_MS);
          wakeHistory = () => {
            clearTimeout(timer);
            resolve();
          };
        });
        wakeHistory = undefined;
      }
      return await answer;
    } finally {
      wakeHistory = undefined;
    }
  };

  return { anchor, turn, whileWaiting };
}
