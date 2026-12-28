"use client";

/**
 * Everything from and to one address. `#/address/<addr>` shows mail the address sent and mail sent to
 * it, newest first, with a direction toggle; this module is the whole of what the view consumes. The
 * device answers all directions from the mirror (`SearchIndex.messagesWith`, lowercased postings over
 * `from.address`, `to[]`, `cc[]`); the archive answers all three since mail 0154's recipient index,
 * and a server before it answers `from` only (the engine re-asks `from` on its refusal). So
 * {@link AddressView.coverage} is the field the view must render a sentence from: `senders-only` means
 * mail sent TO the address older than this mirror is missing and we know it. The toggle reaches the
 * wire: one archive request per (address, direction), and a toggle back re-uses the answer held —
 * except an answer taken mid-import, which is never held, so the toggle back asks for it again
 * instead of serving the stale one.
 */

/**
 * A dependency that is not obvious: mail this account SENT is in the mirror, although its folder is
 * `"Sent"` — outside the six `Folder` members, so it matches no pile view. It arrives anyway:
 * `recordSent` (`packages/core/src/sent-record.ts`) writes a real `messages` row through ordinary
 * ingest, the Sent-folder watch is the backstop, and `/sync`'s snapshot filters on account and
 * `deleted_at is null` with no folder filter (`packages/services/src/sync-service.ts`) —
 * `messagesWith` selects on the from/to/cc fields, never the folder. Covered both ways: one case
 * asserts the snapshot emits a folder outside the union, another that the selector labels such a row.
 */

import type { EngineMessage } from "@ohmail/wire";
import { atStamp } from "../engine/context.js";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  createSessionReask,
  type AddressCounts,
  type AddressDirection,
  type OhmailEngine,
  type SearchHit as EngineSearchHit,
  type ServerAddressOutcome,
} from "@ohmail/client-engine";

export type { AddressCounts, AddressDirection } from "@ohmail/client-engine";

/** The default, and the one the route means when the hash names no direction. */
export const DEFAULT_ADDRESS_DIRECTION: AddressDirection = "any";

/** The three directions in the order the toggle renders them. */
export const ADDRESS_DIRECTIONS: readonly AddressDirection[] = ["any", "from", "to"];

/**
 * What the archive pass is doing for the address currently open. `unavailable` is a first-class
 * answer, not a failure: the demo has no server and the desktop tier has no Cloud, so "there is no
 * archive behind this client", "the archive has not answered yet" and "the archive refused" are
 * three different true sentences, and a view that renders any two identically is lying about one.
 * `direction` on `ready` is the direction the server answered, which is not necessarily the one on
 * screen — see {@link AddressView.coverage}.
 */
export type AddressArchive =
  | { state: "searching" }
  /**
   * `importing`: the store has not taken in the whole mailbox, so `total` is of the mail synced so far.
   * `atLeast`: the store counted up to its cap, so `total` is a lower bound.
   */
  | {
      state: "ready";
      items: EngineMessage[];
      total: number;
      direction: AddressDirection;
      importing: boolean;
      atLeast?: true;
    }
  /**
   * `retry` hangs off THIS arm and no other, so "ask again" cannot be offered where there is
   * nothing to ask again: `unavailable` means there is no archive behind this client at all and
   * `ready` has already answered. A retry control over either would be a button that does
   * nothing, which is the same defect as a missing one and harder to see.
   */
  | { state: "failed"; error: string; errorClass: string; retry: () => void }
  | { state: "unavailable" };

/** The pass's answer as a store read hears it — the one re-ask rule reads it (`createSessionReask`). */
function passSignal() {
  const listeners = new Set<() => void>();
  let now: AddressArchive = { state: "searching" };
  return {
    set(next: AddressArchive): void {
      now = next;
      for (const l of [...listeners]) l();
    },
    subscribe: (cb: () => void): (() => void) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    cause: (): string | null => (now.state === "failed" ? now.errorClass : null),
    answered: (): boolean => now.state === "ready",
  };
}

/**
 * Does the archive's answer cover the direction on screen? Derived here rather than worked out by the
 * view, because getting it wrong is silent: an older server answers `from` always, so a view
 * comparing nothing renders the from-half under "To them" and the numbers add up. `complete` — the archive
 * answered the direction being shown (or is unavailable/failed and the view states that instead).
 * `senders-only` — the archive answered `from` while the view shows "All" or "To them"; the view
 * must say that mail sent TO this address, older than this device's mirror, is not in the list. The
 * sentence belongs to the view; the fact belongs here.
 */
export type AddressCoverage = "complete" | "senders-only";

/** One row, and where it came from — the archive-only ones are marked on screen. */
export interface AddressHit {
  hit: EngineSearchHit;
  /** True when the archive returned it and this device's mirror does not hold the row. */
  archiveOnly: boolean;
}

/** What the view renders. The designer's AddressView consumes exactly this and nothing else. */
export interface AddressView {
  /**
   * Device rows first, then the archive's extras where they answer the direction on screen, each half
   * newest-first. Not one re-sorted list, deliberately: the device holds every direction and the
   * archive holds one, so interleaving by date would mix a complete answer with a partial one into a
   * timeline where the reader cannot tell which rows could be missing. The archive's half is present
   * under `any` and under the direction the archive itself answered, absent otherwise — under
   * "To them" against a sender-only archive this is the device's rows alone.
   */
  items: AddressHit[];
  /** Per-direction counts over the DEVICE's mirror. `any` is the union — never `from + to`. */
  counts: AddressCounts;
  archive: AddressArchive;
  /** Whether `archive` covers `direction`. See {@link AddressCoverage}. */
  coverage: AddressCoverage;
  /**
   * THE DEVICE HALF IS NOT FINISHED — the engine's instant index is still filling, so `items` and
   * `counts` are over less than this mirror holds. A separate field and not a zero count: "none
   * from this address" and "not looked yet" are different sentences, and printing the first while
   * the second is true is the shape of false state this view exists to avoid.
   */
  indexing: boolean;
}

/**
 * THE DEVICE HALF — pure, synchronous, total. Every message in this mirror involving `address`,
 * in `direction`, newest first, plus the counts for all three directions.
 *
 * Exported beside the hook because it is the part with no React in it: a non-React caller (a
 * test, a keyboard handler counting rows before it navigates) needs the answer without an
 * effect, and the hook is this function plus the archive pass.
 */
export function messagesWith(
  engine: OhmailEngine,
  address: string,
  direction: AddressDirection = DEFAULT_ADDRESS_DIRECTION,
): { items: EngineSearchHit[]; counts: AddressCounts; indexing: boolean } {
  return engine.messagesWith(address, direction);
}

/**
 * The whole view — the device half now, the archive's half when it lands. `version` is the mirror's
 * change stamp and a dependency for the reason `SearchView`'s local pass takes it: the engine's index
 * is cached on that stamp, so a mirror that moves must re-derive the list. The archive pass is keyed
 * by the address it answers, and an answer for an address the reader has navigated away from is
 * discarded — showing it would attach one person's mail to another person's name, worse here than on
 * the search box because the header states whose mail this is. No debounce: an address view is opened
 * by a click, not typed into, so there is already one request per opened view.
 */
export function useAddressView({
  engine,
  version,
  address,
  direction = DEFAULT_ADDRESS_DIRECTION,
  limit,
}: {
  engine: OhmailEngine;
  version: number;
  address: string;
  direction?: AddressDirection;
  limit?: number;
}): AddressView & { deviceMessages: EngineMessage[] } {
  // A sliced build can finish while the mirror stamp stays unchanged.
  const subscribe = useCallback((notify: () => void) => engine.subscribe(notify), [engine]);
  const revision = useSyncExternalStore(
    subscribe,
    () => engine.searchIndexRevision(),
    () => 0,
  );
  // One pass over the address index serves the all-directions view; a single direction still asks.
  const all = useMemo(
    () => atStamp(version, atStamp(revision, engine.messagesWith(address, "any"))),
    [engine, address, version, revision],
  );
  const device = useMemo(
    () =>
      direction === "any"
        ? all
        : atStamp(version, atStamp(revision, engine.messagesWith(address, direction))),
    [all, engine, address, direction, version, revision],
  );
  const deviceMessages = useMemo(() => all.items.map((hit) => hit.message), [all.items]);
  const archive = useArchivePass(engine, address, direction, limit);

  const items = useMemo<AddressHit[]>(() => {
    const rows: AddressHit[] = device.items.map((hit) => ({ hit, archiveOnly: false }));
    if (archive.state !== "ready") return rows;
    /**
     * The archive's rows only where they answer the question on screen. An answer is about one
     * direction; its rows belong in a list showing everything or exactly that direction — nowhere
     * else. An older server's `from` rows under "To them" would put mail the address SENT into a
     * list titled "To them": the false claim this module's header warns against, with a 200.
     * `direction === archive.direction`, the conservative side: an archive answering `any` under a
     * screen showing `from` contributes nothing. The view applies the same rule to what it
     * renders; this one decides what the contract yields, and its absence is the silent one.
     */
    if (!(direction === "any" || direction === archive.direction)) return rows;
    const held = new Set(device.items.map((h) => h.message.id));
    for (const message of archive.items) {
      if (held.has(message.id)) continue;
      held.add(message.id);
      // Score 0 and no matches, exactly as the device half's hits carry: an address query is an
      // equality and has no relevance dimension. See `AddressResult` in the client engine.
      rows.push({ hit: { message, score: 0, matches: [] }, archiveOnly: true });
    }
    return rows;
  }, [device.items, archive, direction]);

  /**
   * `senders-only` exactly when the archive ANSWERED and answered a narrower direction than the
   * one on screen. Keyed on the answer's own `direction` rather than on "the toggle is not
   * `from`": a server with the recipient index answers the direction asked and this is
   * `complete`; one before it answers `from` and the caveat stays.
   */
  /**
   * A blank address is not a question, so it has no shortfall — its own case, not folded into "the
   * archive answered everything asked of it". Without it the rule reads `ready` + `from` against a
   * toggle of `any` and answers `senders-only`, printing "the archive cannot be searched by recipient
   * yet" over a screen with no subject and no rows. `total === 0` is deliberately not the test: a
   * real address with nothing in the from-half still has the shortfall — mail sent to that person may
   * be in the archive — so keying on emptiness would hide the caveat exactly where it is most needed.
   */
  const asked = address.trim() !== "";
  const coverage: AddressCoverage =
    asked && archive.state === "ready" && archive.direction !== direction ? "senders-only" : "complete";

  return {
    items,
    counts: device.counts,
    archive,
    coverage,
    indexing: device.indexing,
    deviceMessages,
  };
}

const SEARCHING: AddressArchive = { state: "searching" };

function useArchivePass(
  engine: OhmailEngine,
  address: string,
  direction: AddressDirection,
  limit: number | undefined,
): AddressArchive {
  const [pass, setPass] = useState<{
    engine: OhmailEngine;
    address: string;
    direction: AddressDirection;
    outcome: AddressArchive;
  } | null>(null);
  /** Answers already held for this address, per direction: a toggle back shows one at once, asking
   * nothing — except mid-import ones, which are never held, so revisiting them asks again. */
  const cache = useMemo(
    () => ({ engine, limit, address, answers: new Map<AddressDirection, AddressArchive>() }),
    [engine, limit, address],
  );
  /**
   * A human press on a failed pass, and nothing else, re-issues the request. A counter rather than a
   * boolean: two presses on a door that keeps refusing must be two requests — a boolean's second
   * press is a no-op that reads as the button being dead. It is a dependency of the effect below, so
   * the retry is the ordinary pass run again and cannot drift from it. Deliberately no automatic
   * re-ask: a failed pass is one door refusing, and a timer turns one person's outage into a request
   * per second from every open view; the reader decides.
   */
  const [retryTick, setRetryTick] = useState(0);
  const available = engine.serverAddressSearchAvailable();
  /* A PASS THE WIRE FAILED — the paired desktop's refusal while the account is out of reach among
     them — is asked again when the server answers a drain, at most REASK_MAX times; the session
     door is not this read's. */
  const { signal, rule } = useMemo(() => {
    const signal = passSignal();
    const rule = createSessionReask(null, {
      subscribe: signal.subscribe,
      cause: signal.cause,
      answered: signal.answered,
      reask: () => setRetryTick((n) => n + 1),
      drains: { completed: () => engine.drainsCompleted(), subscribe: (cb) => engine.subscribe(cb) },
    });
    return { signal, rule };
  }, [engine]);
  // Per question on screen: an abandoned in-flight retry belongs to the previous question, and its
  // re-ask budget does not carry over to the direction now shown.
  useEffect(() => rule.attach(), [rule, address, direction, limit]);
  const put = useCallback(
    (next: { address: string; direction: AddressDirection; outcome: AddressArchive }): void => {
      signal.set(next.outcome);
      // A mid-import answer clears everything held: the import indicator covers the whole
      // account, so an earlier completed direction predates this import. Completed answers
      // are held; every live outcome is published either way.
      if (next.address === cache.address && next.outcome.state === "ready") {
        if (next.outcome.importing) cache.answers.clear();
        else cache.answers.set(next.direction, next.outcome);
      }
      setPass({ ...next, engine: cache.engine });
    },
    [signal, cache],
  );

  useEffect(() => {
    if (address.trim() === "") {
      // A BLANK ADDRESS IS AN ANSWERED QUESTION, NOT A PENDING ONE. Leaving the pass null read
      // as `searching` below — a view showing "searching the archive" for a question nobody will
      // ever ask, for ever. It is unreachable from the router (`parseHash` refuses an address
      // branch with an empty segment), which is exactly why it is worth stating rather than
      // leaving to a fallback: this is the shape a reader takes for a guarantee.
      //
      // `ready` with nothing, in the direction on screen — byte for byte what
      // `OhmailEngine.searchAddressServer` itself answers for a blank address, so the contract
      // and the engine cannot disagree about what "nothing to ask" looks like.
      put({
        address,
        direction,
        outcome: { state: "ready", items: [], total: 0, direction, importing: false },
      });
      return;
    }
    if (!available) {
      put({ address, direction, outcome: { state: "unavailable" } });
      return;
    }
    // Only answers are held, so a failed direction is always asked again.
    const kept = cache.answers.get(direction);
    if (kept) {
      put({ address, direction, outcome: kept });
      return;
    }
    let live = true;
    put({ address, direction, outcome: { state: "searching" } });
    // `searchAddressServer` never rejects — the outcome is a value the view renders, so there is
    // no unhandled promise here and no error boundary over somebody's mailbox.
    void engine
      .searchAddressServer(address, {
        direction,
        ...(cache.limit !== undefined ? { limit: cache.limit } : {}),
      })
      .then((outcome: ServerAddressOutcome) => {
        if (!live) return;
        put({
          address,
          direction,
          outcome: archiveOutcome(outcome, () => setRetryTick((n) => n + 1)),
        });
      });
    return () => {
      live = false;
    };
  }, [engine, address, direction, available, retryTick, put, cache]);

  /** The archive's answer, but only while it still belongs to the address and direction on screen. */
  return pass && pass.engine === engine && pass.address === address && pass.direction === direction
    ? pass.outcome
    : (cache.answers.get(direction) ?? SEARCHING);
}

function archiveOutcome(outcome: ServerAddressOutcome, retry: () => void): AddressArchive {
  if (outcome.state === "ready") {
    return {
      state: "ready",
      items: outcome.items,
      total: outcome.total,
      direction: outcome.direction,
      importing: outcome.importing === true,
      ...(outcome.totalExact === false ? { atLeast: true as const } : {}),
    };
  }
  if (outcome.state === "failed") {
    return {
      state: "failed",
      error: outcome.error,
      errorClass: outcome.errorClass,
      retry,
    };
  }
  return { state: "unavailable" };
}
