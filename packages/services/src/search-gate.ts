import { ServiceError } from "./errors.js";
import type { SearchSupersede } from "./context.js";

/**
 * THE SEARCH GATE — how many searches one process runs on one connection pool, and which of one account's searches
 * still has somebody waiting for it.
 *
 * A pooled handle has a few read connections (`POOLED_MAX_CONNECTIONS`, eight per API process) that every route
 * shares. A search can hold one for seconds; a person typing on a client that does not abandon its replaced
 * questions sent a page per settled question, each held to its end, and the pool's waiters (sync, sign-in) were
 * refused (`db_busy`). So:
 *
 * - at most {@link SEARCH_RUNNING_MAX} searches RUN per pool, and one per account; the next waits its turn in
 *   arrival order (an account's second search lets the next account's go first), at most {@link SEARCH_QUEUE_WAIT_MS},
 *   and is then told the store is busy ({@link SearchBusyError}), an answer the service gives as a normal page that
 *   says so;
 * - a NEW QUESTION (a first page asking something its older searches do not) replaces every older search of the same
 *   account and the same asker (`scope`: the client's search lane where it names one, else its session): a queued
 *   one leaves the queue at once, a running one stops at its next check point ({@link SearchSupersede}) and its caller
 *   is answered at once. A cursor page, a count or the same question asked again never replaces anything: they are
 *   one question's follow-ups, or a second tab asking the same; another device's searches are its own;
 * - a request whose client left (its signal aborted) leaves the queue, or stops at its next check point, the same way.
 *
 * A SLOT IS FREED WHEN THE WORK SETTLES, never when its caller is answered: a statement whose client left runs on
 * until its own time limit ends it (no cancellation is sent through a transaction-mode pooler, `client.ts`), and the
 * cap counts what the database is doing. No query text reaches this module: a question is compared by a key the
 * service hands in and keeps nowhere else.
 */

/** Searches running at once per pool: a quarter of the API process's eight read connections. */
export const SEARCH_RUNNING_MAX = 2;
/**
 * How long a search waits for a running one to end before it is told the store is busy: about a page's own time limit
 * (`SEARCH_PAGE_TIMEOUT_MS`), so a new question queued behind its replaced one, whose statement runs on to its
 * limit, normally gets its turn.
 */
export const SEARCH_QUEUE_WAIT_MS = 2_000;

/** The gate's wait ran out: every slot stayed busy. Answered as a normal page that says so, never as a fault. */
export class SearchBusyError extends Error {
  constructor() {
    super("the store's searches are all busy; ask again shortly");
    this.name = "SearchBusyError";
  }
}

/** The answer to a search a newer question replaced, or whose client left: its caller has moved on. */
export const supersededError = (): ServiceError =>
  new ServiceError("search_superseded", 409, "a newer search replaced this one, or its client left");

/** One admitted search: its check points, the promise that rejects once it is replaced, and its slot's release. */
export interface SearchTicket {
  readonly supersede: SearchSupersede;
  /** Rejects with {@link supersededError} once the search is replaced or its client leaves; never resolves. */
  readonly stopped: Promise<never>;
  /** The work settled: the slot goes to the next in line. Idempotent. */
  done(): void;
}

export interface SearchAsk {
  readonly accountId: string;
  /** The question's key: a first page whose key differs from an older search's replaces it ({@link replaces}). */
  readonly question: string;
  /** A first page (no cursor, the page asked): only such a request replaces older searches. */
  readonly replaces: boolean;
  /** Who asks within the account (a search lane, else a session): a new question replaces only its own asker's. */
  readonly scope?: string;
  /** The client's leave. */
  readonly signal?: AbortSignal;
}

export interface SearchGate {
  /** A slot for this search, in arrival order: a ticket, or {@link SearchBusyError} past the wait, or superseded. */
  enter(ask: SearchAsk): Promise<SearchTicket>;
  census(): { running: number; queued: number };
}

interface Entry {
  readonly accountId: string;
  readonly question: string;
  readonly scope: string;
  stopped: boolean;
  /** Set while it waits in the queue: admit it, or refuse it. */
  waiting: { admit: () => void; refuse: (err: Error) => void } | null;
  stop: (err: ServiceError) => void;
}

export function createSearchGate(opts: { running?: number; waitMs?: number } = {}): SearchGate {
  const max = opts.running ?? SEARCH_RUNNING_MAX;
  const waitMs = opts.waitMs ?? SEARCH_QUEUE_WAIT_MS;
  let running = 0;
  const queue: Entry[] = [];
  const byAccount = new Map<string, Set<Entry>>();
  /** The accounts with a search running: one each. */
  const busy = new Set<string>();

  const forget = (e: Entry): void => {
    const set = byAccount.get(e.accountId);
    set?.delete(e);
    if (set?.size === 0) byAccount.delete(e.accountId);
  };
  const leaveQueue = (e: Entry): void => {
    const i = queue.indexOf(e);
    if (i >= 0) queue.splice(i, 1);
  };
  /** The first in line whose account has nothing running, while a slot is free. */
  const next = (): void => {
    while (running < max) {
      const i = queue.findIndex((e) => !busy.has(e.accountId));
      if (i < 0) return;
      const [e] = queue.splice(i, 1);
      running += 1;
      busy.add(e!.accountId);
      e!.waiting?.admit();
    }
  };
  /** Stop `e`: out of the queue with the refusal, or flagged for its next check point and its caller answered. */
  const stopEntry = (e: Entry): void => {
    if (e.stopped) return;
    e.stopped = true;
    const err = supersededError();
    if (e.waiting !== null) {
      leaveQueue(e);
      forget(e);
      const w = e.waiting;
      e.waiting = null;
      w.refuse(err);
      return;
    }
    e.stop(err);
  };

  return {
    enter(ask) {
      const set = byAccount.get(ask.accountId) ?? new Set<Entry>();
      const scope = ask.scope ?? "";
      if (ask.replaces) for (const older of [...set]) if (older.scope === scope && older.question !== ask.question) stopEntry(older);
      let stop: (err: ServiceError) => void = () => undefined;
      const stopped = new Promise<never>((_, reject) => { stop = reject; });
      // Read by a race the caller may never run: a rejection nobody awaits is not a fault.
      stopped.catch(() => undefined);
      const entry: Entry = { accountId: ask.accountId, question: ask.question, scope, stopped: false, waiting: null, stop };
      set.add(entry);
      // Set after adding: replacing may have dropped the last older entry, and the mapping must stay.
      byAccount.set(ask.accountId, set);
      let released = false;
      const onAbort = (): void => stopEntry(entry);
      const ticket = (): SearchTicket => {
        const check = (): void => { if (entry.stopped) throw supersededError(); };
        return {
          supersede: {
            inline: true,
            check,
            // One turn of the loop first, so a newer question that arrived during the last statement is seen.
            turn: () => new Promise<void>((resolve, reject) => {
              setImmediate(() => { try { check(); resolve(); } catch (err) { reject(err); } });
            }),
          },
          stopped,
          done() {
            if (released) return;
            released = true;
            ask.signal?.removeEventListener("abort", onAbort);
            forget(entry);
            running -= 1;
            busy.delete(entry.accountId);
            next();
          },
        };
      };
      if (ask.signal?.aborted) {
        forget(entry);
        return Promise.reject(supersededError());
      }
      ask.signal?.addEventListener("abort", onAbort, { once: true });
      if (running < max && !busy.has(ask.accountId) && !queue.some((e) => !busy.has(e.accountId))) {
        running += 1;
        busy.add(ask.accountId);
        return Promise.resolve(ticket());
      }
      return new Promise<SearchTicket>((resolve, reject) => {
        const timer = setTimeout(() => {
          if (entry.waiting === null) return;
          entry.waiting = null;
          leaveQueue(entry);
          forget(entry);
          ask.signal?.removeEventListener("abort", onAbort);
          reject(new SearchBusyError());
        }, waitMs);
        (timer as { unref?: () => void }).unref?.();
        entry.waiting = {
          admit: () => { clearTimeout(timer); entry.waiting = null; resolve(ticket()); },
          refuse: (err) => { clearTimeout(timer); ask.signal?.removeEventListener("abort", onAbort); reject(err); },
        };
        queue.push(entry);
      });
    },
    census() {
      return { running, queued: queue.length };
    },
  };
}

/** One gate per pool: every handle and bound view over it shares the pool's connections, and so its gate. */
const gates = new WeakMap<object, SearchGate>();

export function searchGateOf(pool: object): SearchGate {
  let gate = gates.get(pool);
  if (gate === undefined) {
    gate = createSearchGate();
    gates.set(pool, gate);
  }
  return gate;
}
