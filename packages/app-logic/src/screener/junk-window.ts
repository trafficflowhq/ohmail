"use client";

/**
 * The Junk window's client state — a live, un-mirrored view of the provider's own \Junk
 * (FOLDERS-SPEC.md §16.2), behind "Use folders". Not in `screener-state.ts` because everything
 * that hook holds comes from the MESSAGE MIRROR, and the whole point of the Junk window is that
 * Junk never enters it: the segment reads the folder itself through `GET /screener/junk` — one page
 * on entry, explicit "Show older", a body per open, held for THIS SESSION only. The honest states:
 * `phase: "failed"` renders the failed sentence and a retry, never an empty list (an empty list
 * claims "your Junk is empty", which a dead dial has no business saying); per-mailbox degrades
 * ride the answer (`"no_junk_folder" | "unreachable"`).
 */

/**
 * The rescue and its second verb: "Not junk" takes the row off the list at the press and says the letter will be moved
 * to the inbox, with Undo for the screener's undo window. The command is recorded when the window closes (or the window
 * unmounts), and the organizer makes the move on its next cycle; the row stays off the list while that command stands
 * (`rescue: "queued"`), and the next read no longer finds it once it is out of Junk. A press that never reached the
 * queue brings the row back and says so; a row the mail server refused comes back `rescue: "refused"` and a fresh press
 * tries once more. "Not junk, always allow" is the same command plus one statement about the SENDER, written in the
 * same transaction — so there is no outcome where one half stands without the other.
 */

/**
 * The search-append: typing filters the LOADED window locally; only when that finds nothing does the hook ask `GET
 * /screener/junk/search` (debounced, once per settled query), and hits are APPENDED under whatever the local filter
 * kept — `visible` is the one list the view renders, so a server hit is selectable and rescuable like a loaded row; a
 * mailbox that did not answer is stated, never a spinner outliving its promise.
 */

/**
 * The one-time sweep offer (§16.1): the first page also reads the sweep preview — mail from earlier verdicts still in
 * `ohmail/Quarantine`; above zero the segment offers one press, the worker executes, and the offer polls until
 * "done". A dismissal remembers the count it dismissed, and the offer returns only when the pile has GROWN past it.
 * Every call goes through {@link JunkWire}, which the host hands in (the browser its Cloud client, the desktop its
 * bridge) or says it has none of: there is no wire of this window's own, and over none nothing is read. The states
 * and sentences are decided above the seam.
 */

import { useDisplayChoice } from "../consent/consent-row.js";
import type { EngineMessage } from "@ohmail/wire";
import { useEffect, useMemo, useRef, useState } from "react";
import { useStableCallback } from "../press/stable-callback.js";
import { UNDO_MS } from "../press/undo-window.js";
import { spamTextMatches } from "../press/quarantine-shelf.js";
import { placeLabel } from "../text/format.js";
import { FOLDER_OF_VIEW, createSessionBodyDoor, type EntityReader, type SessionBodyHeld } from "@ohmail/client-engine";
import type { ToastFn } from "../press/report.js";
import type { Translator } from "../text/translator.js";
import type {
  JunkItemWire, JunkMailboxWire, JunkPageWire, JunkRescueWire,
  JunkSearchWire, JunkSweepWire,
} from "./junk-answers.js";
import { durableSet } from "../storage/durable.js";
import type { StorageScope } from "../storage/scope.js";
import { useKeptRescues, type KeptRescue } from "./kept-rescues.js";
import { useDerivedVersion, useEngine } from "../engine/context.js";

/**
 * One row's stable key. EPOCH-SCOPED: a UID names a message only within one UIDVALIDITY, so a
 * key without the epoch would alias a recreated folder's reused numbers onto the old rows'
 * selection and session body cache — the stale body under the new subject.
 */
export const junkKeyOf = (i: { mailboxId: string; uidValidity: string; uid: number }): string =>
  `${i.mailboxId}:${i.uidValidity}:${i.uid}`;

/**
 * Incoming rows minus every key already held, first row of each key kept in order. A repeated FETCH
 * answer repeats an envelope; without this the walk's keys repeat it too and the letter behind it
 * stays unreachable.
 */
const freshRows = (held: readonly JunkItemWire[], incoming: readonly JunkItemWire[]): JunkItemWire[] => {
  const seen = new Set(held.map(junkKeyOf));
  const kept: JunkItemWire[] = [];
  for (const row of incoming) {
    const key = junkKeyOf(row);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(row);
  }
  return kept;
};

/** The six calls the window makes, behind one seam a host can replace with its own transport. */
export interface JunkWire {
  list(opts?: { cursor?: string }): Promise<JunkPageWire>;
  body(mailboxId: string, uid: number, uidValidity: string): Promise<{ subject: string; text: string }>;
  rescue(mailboxId: string, uid: number, uidValidity: string, opts?: { allow?: { sender: string; pressedMsAgo?: number } }): Promise<JunkRescueWire>;
  /** Clear a refused rescue command by its id; the message stays in Junk. */
  dismissRescue(rescueId: string): Promise<unknown>;
  search(q: string, cursor?: string): Promise<JunkSearchWire>;
  sweepPreview(): Promise<JunkSweepWire>;
  sweepRequest(confirmation: string): Promise<JunkSweepWire>;
  /**
   * A wire's 410 — the row is gone from Junk — must be recognisable above the seam: the
   * browser's client throws `ApiError` with the status, a host wire answers this predicate. Only
   * the BODY read raises one now; the rescue records a command and never touches the server.
   */
  isGone(err: unknown): boolean;
  /** The server's error CODE, when the wire carried one. */
  codeOf(err: unknown): string | null;
}

/**
 * NO WIRE: the host named none. Every call is refused here, and nothing is dialled: not the page's own session
 * either. The window says it is not supported, and the shell withholds it.
 */
const refused = (): Promise<never> => Promise.reject(new Error("ohmail: no Junk wire stands behind this shell"));
const NO_WIRE: JunkWire = {
  list: refused, body: refused, rescue: refused, dismissRescue: refused, search: refused,
  sweepPreview: refused, sweepRequest: refused, isGone: () => false, codeOf: () => null,
};

/**
 * AN ANSWER IS READ BY ITS SHAPE: a page, a search or a preview without its arrays is a FAILED ask,
 * taken by each call's own failed branch, never a throw in the render or an unhandled rejection.
 */
const hasArrays = (v: unknown, ...keys: string[]): boolean =>
  typeof v === "object" && v !== null && keys.every((k) => Array.isArray((v as Record<string, unknown>)[k]));
const isPreview = (v: unknown): boolean => {
  const held = hasArrays(v, "mailboxes") ? (v as { held?: unknown }).held : null;
  return held !== null && (held === undefined || hasArrays(held, "ids"));
};
function shaped<T>(ask: Promise<T>, ok: (v: unknown) => boolean): Promise<T> {
  return ask.then((v) => {
    if (!ok(v)) throw new TypeError("junk answer without its arrays");
    return v;
  });
}
function checkedWire(w: JunkWire): JunkWire {
  const page = (v: unknown) => hasArrays(v, "items", "mailboxes");
  return {
    ...w,
    list: (opts) => shaped(w.list(opts), page),
    search: (q, cursor) => shaped(cursor === undefined ? w.search(q) : w.search(q, cursor), page),
    sweepPreview: () => shaped(w.sweepPreview(), isPreview),
    sweepRequest: (confirmation) => shaped(w.sweepRequest(confirmation), isPreview),
  };
}

/** What one settled junk-body ask holds — the wire's own answer, subject included. */
type JunkBodyWireAnswer = { subject: string; text: string };

export type JunkBodyPhase =
  | { phase: "idle" }
  /**
   * `attempt` numbers each ask for one row, so the preview can REMOUNT its body anatomy per
   * try — a retry that reused the mount kept the expired stall timer's "failed" face over the
   * live second request.
   */
  | { phase: "loading"; attempt: number }
  | { phase: "ready"; text: string }
  | { phase: "failed" };

/** The search-append's state — see the module header. */
export interface JunkSearchControl {
  query: string;
  setQuery: (q: string) => void;
  /**
   * `idle` — no query; `local` — the loaded window is filtered and the server has not been
   * asked (it is asked automatically when the filter finds nothing, or on the human press);
   * `searching` — a server search is in flight; `done` — it answered (hits may be empty);
   * `failed` — the request itself failed (a per-mailbox timeout is NOT this: it answers `done`
   * with that mailbox stated `unreachable`).
   */
  phase: "idle" | "local" | "searching" | "done" | "failed";
  /** Server hits NOT already among the locally-kept rows. */
  hits: JunkItemWire[];
  /** How many of `visible` are locally-kept rows — the server's appended hits begin after them. */
  localCount: number;
  /** Per-mailbox states of the last server search — an `unreachable` one "could not be searched". */
  mailboxes: JunkMailboxWire[];
  truncated: boolean;
  nextCursor?: string | null;
  /** Ask the server for THIS query now — the human press behind `local`, or a retry after `failed`. */
  searchServer: () => void;
}

/** The one-time sweep offer's state — see the module header. */
export interface JunkSweepControl {
  /**
   * `unknown` — not read yet (or the read failed: no offer is made on a guess); `none` — nothing
   * to offer (empty pile, or dismissed at this size); `offer` — the pile is shown with its
   * number; `pending` — pressed, the worker has not emptied it yet; `done` — emptied after a
   * press this session; `stranded` — candidates remain but NONE can move (every mailbox that
   * holds them has no Junk folder), so there is nothing to press and "empty" would be a lie;
   * `failed` — the press itself could not be recorded.
   */
  phase: "unknown" | "none" | "offer" | "pending" | "done" | "stranded" | "failed";
  preview: JunkSweepWire | null;
  /** The size of the exact preview accepted by the server for this session's request. */
  requestedCount?: number;
  requesting: boolean;
  request: (confirmation?: string) => void;
  dismiss: () => void;
}

export interface JunkWindowControl {
  /**
   * IS THERE A SERVER BEHIND THIS CONTROL — true where the host handed a wire, false where it
   * said it has none. The shell passes the control to the view only when this is true:
   * the hosted DESKTOP aliases the api client to a refusing stub while its suggest wire makes
   * the broader "is there a server to ask" read true, and a control wired to a stub rendered a
   * permanent loading state over the hidden Spam segment (review finding on this commit).
   */
  supported: boolean;
  /** The list read's own state — `failed` is rendered as failed, never as empty. */
  phase: "loading" | "ready" | "failed";
  /** The loaded window — the newest page plus whatever "Show older" appended. */
  items: JunkItemWire[];
  /**
   * WHAT THE VIEW RENDERS: `items` with no query; with one, the locally-kept rows followed by
   * the server's hits. Selection, body-on-open and the rescue all address rows from THIS list.
   */
  visible: JunkItemWire[];
  mailboxes: JunkMailboxWire[];
  nextCursor: string | null;
  olderLoading: boolean;
  /** Re-ask after a failure (a human press), or refresh the window. */
  reload: () => void;
  loadOlder: () => void;
  /** The session body cache: opening twice costs one fetch; closing the app forgets it. */
  bodyFor: (item: JunkItemWire) => JunkBodyPhase;
  /**
   * Fetch the body on open. `retry: true` REPLACES whatever the cache holds — the human's
   * Retry after a stall must dispatch even while a hung first ask still shows `loading`
   * (review finding: the automatic open refuses non-failed entries, so Retry did nothing).
   */
  openBody: (item: JunkItemWire, opts?: { retry?: boolean }) => void;
  /**
   * "Not junk" — the rescue. The row leaves the list at the press; the command is recorded when Undo is gone.
   * `allow: true` is the second verb — "Not junk, always allow" — same press, plus the sender's
   * rules (their spam rule off, their allow minted) written before the move.
   */
  rescue: (item: JunkItemWire, opts?: { allow?: boolean }) => void;
  rescuing: (item: JunkItemWire) => boolean;
  /** Clear a refused rescue: the row stays, the message stays in Junk, the refusal goes. */
  dismissRescue: (item: JunkItemWire) => void;
  search: JunkSearchControl;
  sweep: JunkSweepControl;
  /**
   * The mirror letters sitting in ohmail/Quarantine, from the last preview that answered. `null`
   * when the server sent no list (an older server): no shelf, never a guess.
   */
  held: JunkHeldControl | null;
}

/** The held ids as the shelf reads them; `truncated` when the server cut the list at its cap. */
export interface JunkHeldControl { ids: ReadonlySet<string>; truncated: boolean }

/** Case-folded substring over subject, sender name and address — the local filter's whole rule. */
export function junkRowMatches(item: JunkItemWire, query: string): boolean {
  // One spelling on both sides: a name can come with its umlaut as two characters.
  return spamTextMatches(item.from, [item], query);
}

/**
 * How old the first page and the preview may be before an entry into the segment reads them
 * again. Only an entry re-reads; staying on the segment never does.
 */
export const JUNK_FIRST_PAGE_FRESH_MS = 30_000;
/**
 * How long after the spam pile changes, or a "Not junk" press, the kept page is read again: the
 * organizer files on its next cycle, so a read at the press would find Junk as it was.
 */
export const JUNK_MOVE_SETTLE_MS = 5_000;
/**
 * How many settle beats re-read the preview while the Junk segment is on screen: the organizer
 * files a verdict on its own cycle, and the open shelf shows it once the preview has it.
 */
export const JUNK_MOVE_SETTLE_BEATS = 12;

/**
 * THE KEPT PAGE. `on`: the shell is up with the window readable (folders on, no demo); its rise
 * reads the page and the preview, so no Screener or Spam entry waits on a dial. `moved`: the
 * mirror's spam pile ({@link junkPileKeyOf}); a change reads both again after the settle. `scope`: whose presses are
 * kept on disk while their Undo stands; without one a press lives in this window alone.
 */
export interface JunkKeep { on: boolean; moved: number; scope?: StorageScope }

/**
 * The mirror letters in the spam pile as ONE NUMBER, their count and an order-free hash of their
 * ids: it changes when a letter enters or leaves, and a scalar pins no list in the shell's frame.
 */
export function junkPileKeyOf(reader: EntityReader): number {
  let count = 0;
  let sum = 0;
  for (const m of reader.list<EngineMessage>("message")) {
    if (m.folder !== FOLDER_OF_VIEW.spam) continue;
    let h = 0x811c9dc5;
    for (let i = 0; i < m.id.length; i++) h = Math.imul(h ^ m.id.charCodeAt(i), 0x01000193);
    sum = (sum + (h >>> 0)) >>> 0;
    count += 1;
  }
  return count * 0x1_0000_0000 + sum;
}

/** {@link junkPileKeyOf} over the shell's mirror, read again on each mirror change while `on`. */
export function useJunkPileKey(on: boolean): number {
  const engine = useEngine();
  const derived = useDerivedVersion();
  return useMemo(() => (on ? junkPileKeyOf(engine.read()) : 0), [on, engine, derived]);
}
/** The Undo capsule's fade, after which the press is sent: the screener decisions' grace (`screener-state.ts`). */
const COMMIT_GRACE_MS = 400;
/** How long a typed query rests before the server is asked for it. */
export const JUNK_SEARCH_DEBOUNCE_MS = 450;
/** How often the queued sweep re-reads its preview, and for how long, before it stops asking. */
export const JUNK_SWEEP_POLL_MS = 5_000;
export const JUNK_SWEEP_POLL_MAX = 36;
/**
 * The per-browser memory of a dismissed offer: the candidate count it was dismissed at, keyed
 * by the ACCOUNT — a shared browser that signs out of one account and into another must not
 * carry the first account's dismissal over. The hook knows no account id, so the key is
 * derived from what the preview itself names: the account's mailbox ids, sorted.
 */
export const JUNK_SWEEP_DISMISSED_KEY = "ohmail.junkSweepDismissedAt";
export const dismissKeyOf = (pv: JunkSweepWire): string =>
  `${JUNK_SWEEP_DISMISSED_KEY}:${pv.mailboxes.map((m) => m.id).sort().join(",")}`;

function dismissedAt(pv: JunkSweepWire, shared: string) {
  const key = dismissKeyOf(pv);
  const [ids, count] = shared.split(":");
  return shared ? (key === JUNK_SWEEP_DISMISSED_KEY + ":" + ids ? Number(count) : 0) : readDismissed(key);
}
function readDismissed(key: string): number {
  try {
    const raw = window.localStorage.getItem(key);
    const n = raw === null ? NaN : Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** A dismissal removes the refusal marks from a row for the rest of the session. */
function strippedOf(rows: JunkItemWire[], dismissed: ReadonlySet<string>): JunkItemWire[] {
  if (dismissed.size === 0) return rows;
  return rows.map((row) => {
    if (row.rescue !== "refused" || row.rescueId === undefined || !dismissed.has(row.rescueId)) return row;
    const { rescue: _r, rescueId: _id, ...rest } = row;
    return rest;
  });
}

/**
 * The window's state machine. `active` is "the Junk segment is on screen AND the feature is on":
 * the first page loads lazily on entry, and a later entry reads it again once it is
 * {@link JUNK_FIRST_PAGE_FRESH_MS} old. `warm` is "the Screener is on screen": its entry reads the
 * page and the preview too, so the first Spam click draws what they answered instead of waiting on
 * a provider dial. `keep` ({@link JunkKeep}) reads them once the shell is up and again after a move.
 * Nothing is fetched while every flag is down. `hostWire` is REQUIRED: the host's own wire, or `"none"` where it
 * has none, which reads nothing at all (a default here read the Junk folder through the page's own session for a
 * host that had named no wire). `t` is the `screener` reader of the catalogue, handed by whoever mounts the window:
 * the sentences are chosen here and read through it.
 */
export function useJunkWindow(
  active: boolean, toast: ToastFn, hostWire: JunkWire | "none", t: Translator, warm = false, keep?: JunkKeep,
): JunkWindowControl {
  const wire = useMemo(() => (hostWire === "none" ? NO_WIRE : checkedWire(hostWire)), [hostWire]);
  const supported = hostWire !== "none";
  const [phase, setPhase] = useState<"loading" | "ready" | "failed">("loading");
  const [rawItems, setItems] = useState<JunkItemWire[]>([]);
  /** The rescue ids dismissed this session: their rows keep showing without a refusal. */
  const [dismissedRescues, setDismissedRescues] = useState<ReadonlySet<string>>(() => new Set());
  const [boxes, setBoxes] = useState<JunkMailboxWire[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [olderLoading, setOlderLoading] = useState(false);
  const [bodies, setBodies] = useState<ReadonlyMap<string, SessionBodyHeld<JunkBodyWireAnswer>>>(
    () => new Map(),
  );
  /**
   * The session body cache's MECHANICS are the engine's (`createSessionBodyDoor` — the Content
   * Door's on-demand arm; this hook proved the pattern and now binds it instead of carrying its
   * own copy). `reopenFailed: true` is this door's policy: the automatic body-on-open fires per
   * selection, so a row that failed once is re-asked when the reader returns to it. The lazy
   * `useState` keeps ONE door per mounted window — the session — and `setBodies` is
   * identity-stable, so handing it in as `onChange` is safe.
   */
  const [bodyDoor] = useState(() =>
    createSessionBodyDoor<JunkBodyWireAnswer>({ onChange: setBodies, reopenFailed: true }),
  );
  const [busy, setBusy] = useState<Set<string>>(() => new Set());
  /** When page one was last asked for (null: never), and whether that ask is still out. */
  const listAskedAt = useRef<number | null>(null);
  const listInFlight = useRef(false);
  /** A stale page must not land over a newer reload's answer. */
  const generation = useRef(0);
  /** A move was seen, or a read failed off the segment, since the last entry read: the next entry reads whatever the age. */
  const moved = useRef(false);
  /** A page is on screen: a read behind it keeps it, and its failure is no new answer. */
  const pageShown = useRef(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** A letter entering the pile is not listed yet; a settle restarted by another move keeps topping up. */
  const arrivalPending = useRef(false);
  const settleRun = useRef(0);
  const onSegment = useRef(active);
  useEffect(() => { onSegment.current = active; }, [active]);

  const fetchFirst = useStableCallback((keep = false) => {
    if (!supported) {
      // No server behind this build: the honest resting state, never an eternal spinner. The
      // shell also withholds the control entirely on `supported`, so this is the belt.
      setPhase("failed");
      return;
    }
    const gen = ++generation.current;
    moved.current = false;
    listAskedAt.current = Date.now();
    listInFlight.current = true;
    // A re-read behind a shown page keeps it on screen until the answer replaces it.
    const behind = keep && pageShown.current;
    if (!behind) {
      pageShown.current = false;
      setPhase("loading");
    }
    void wire.list().then(
      (page) => {
        if (generation.current !== gen) return;
        listInFlight.current = false;
        pageShown.current = true;
        setItems(freshRows([], page.items));
        setBoxes(page.mailboxes);
        setNextCursor(page.nextCursor);
        setPhase("ready");
      },
      () => {
        if (generation.current !== gen) return;
        listInFlight.current = false;
        if (behind || !onSegment.current) moved.current = true;
        if (behind) return;
        // FAILED, not empty — the §16.2 rule. The retry is the human's or the next entry's.
        setPhase("failed");
      },
    );
  });

  const reload = useStableCallback(() => {
    fetchFirst();
  });

  const loadOlder = useStableCallback(() => {
    if (nextCursor === null || olderLoading) return;
    const gen = generation.current;
    setOlderLoading(true);
    void wire.list({ cursor: nextCursor }).then(
      (page) => {
        setOlderLoading(false);
        if (gen !== generation.current) return;
        /**
         * AN EPOCH RESET IS A RESTART, NOT AN APPEND. The server STATES which mailbox's cursor
         * it discarded (`reset` on the mailbox row — stated, not inferred, because a reset
         * folder that is now EMPTY contributes no row to infer from). That mailbox's rows in
         * this answer are its new TOP page; appending them under the old rows would file the
         * folder's newest mail at the bottom of the window, and splicing per mailbox would
         * leave the OTHER mailboxes' pages half-consumed. So the window starts over with a
         * real cursorless first page — `reload()` — which is correct for every mailbox at
         * once (round 3's finding on the single-mailbox restart).
         */
        if (page.mailboxes.some((m) => m.reset === true)) {
          fetchFirst();
          return;
        }
        setItems((cur) => {
          // Appended, never re-sorted: the reader asked for OLDER, below what they have. A row
          // this session PRESSED is not filtered out — it is still in Junk until the organizer
          // moves it, and the server's answer already says `rescue: "queued"` about it.
          return [...cur, ...freshRows(cur, page.items)];
        });
        setBoxes(page.mailboxes);
        setNextCursor(page.nextCursor);
      },
      () => {
        setOlderLoading(false);
        toast(t("junkFailed"));
      },
    );
  });

  const bodyFor = useStableCallback(
    (item: JunkItemWire): JunkBodyPhase => {
      const held = bodies.get(junkKeyOf(item));
      if (held === undefined) return { phase: "idle" };
      if (held.phase === "settled") return { phase: "ready", text: held.outcome.text };
      return held;
    });

  // One fetch per session per message, retry-replaces-a-hung-ask, superseded completions
  // dropped — the shared door's contract (see its header; the findings this hook's inline copy
  // carried are recorded there).
  const openBody = useStableCallback((item: JunkItemWire, opts: { retry?: boolean } = {}) => {
    bodyDoor.open(
      junkKeyOf(item),
      () => wire.body(item.mailboxId, item.uid, item.uidValidity),
      opts,
    );
  });

  /* ── THE SEARCH-APPEND ─────────────────────────────────────────────────────────────────── */
  const [query, setQueryState] = useState("");
  const [searchPhase, setSearchPhase] = useState<JunkSearchControl["phase"]>("idle");
  const [rawHits, setHits] = useState<JunkItemWire[]>([]);
  /** Cached and loaded rows read through the dismissals, so a retyped term shows the same rows. */
  const items = useMemo(() => strippedOf(rawItems, dismissedRescues), [rawItems, dismissedRescues]);
  const hits = useMemo(() => strippedOf(rawHits, dismissedRescues), [rawHits, dismissedRescues]);
  const [searchBoxes, setSearchBoxes] = useState<JunkMailboxWire[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [searchNextCursor, setSearchNextCursor] = useState<string | null>(null);
  /** What is typed RIGHT NOW — a settling answer applies to the screen only if its term is this. */
  const queryRef = useRef("");
  /**
   * The server's answer PER SETTLED TERM, for this session: one ask per term, and a term typed
   * again shows the answer it already earned instead of an empty `local` that the debounce
   * refuses to fill (the answer was discarded while the term stayed marked asked).
   */
  const answers = useRef(new Map<string, JunkSearchWire>());
  /**
   * Terms with an ask IN FLIGHT. Without this, leaving a pending term and typing it again finds
   * no cached answer and kicks a SECOND provider search — and whichever finishes last would
   * write the cache. One ask per term at a time; the cache is written by the
   * ask that ran, whatever generation is current on screen.
   */
  const pendingTerms = useRef(new Set<string>());
  /**
   * Rows a "Not junk" took off the list: `held` while its Undo stands (nothing asked yet), `sent` once the command is
   * recorded. A sent row comes back only when the mail server refused the move.
   */
  const [leaving, setLeaving] = useState<ReadonlyMap<string, "held" | "sent">>(() => new Map());
  const localKept = useMemo(() => {
    const listed = (i: JunkItemWire): boolean => {
      const state = leaving.get(junkKeyOf(i));
      return state === undefined || (state === "sent" && i.rescue === "refused");
    };
    const term = query.trim();
    return items.filter((i) => listed(i) && (term.length === 0 || junkRowMatches(i, query)));
  }, [items, query, leaving]);

  const searchServer = useStableCallback((q?: string) => {
    const term = (q ?? query).trim();
    if (term.length === 0 || pendingTerms.current.has(term)) return;
    pendingTerms.current.add(term);
    setSearchPhase("searching");
    const held = answers.current.get(term);
    const cursor = held?.nextCursor ?? undefined;
    const read = cursor === undefined ? wire.search(term) : wire.search(term, cursor);
    void read.then(
      (page) => {
        pendingTerms.current.delete(term);
        const reset = new Set(page.mailboxes.filter((box) => box.reset).map((box) => box.id));
        const previous = cursor === undefined ? [] : (held?.items ?? []).filter((row) => !reset.has(row.mailboxId));
        const merged = [...previous, ...freshRows(previous, page.items)];
        const answer = { ...page, items: merged };
        answers.current.set(term, answer);
        // The answer reaches the SCREEN iff its term is what is typed right now — a person who
        // left the term and came back mid-flight sees it settle (a generation
        // counter stranded exactly that return in `searching`), and an answer for an abandoned
        // term goes only to the cache it came for.
        if (queryRef.current.trim() !== term) return;
        setHits(answer.items);
        setSearchBoxes(answer.mailboxes);
        setTruncated(answer.truncated);
        setSearchNextCursor(answer.nextCursor ?? null);
        setSearchPhase("done");
      },
      () => {
        pendingTerms.current.delete(term);
        if (queryRef.current.trim() !== term) return;
        if (cursor === undefined) {
          setHits([]);
          setSearchBoxes([]);
          setTruncated(false);
        }
        setSearchPhase("failed");
      },
    );
  });

  const setQuery = useStableCallback((q: string) => {
    setQueryState(q);
    queryRef.current = q;
    // A NEW query clears the screen's answer (hits for the old words under the new filter would
    // be the window claiming a match it never checked). A term the server ALREADY answered this
    // session shows that answer again (minus anything rescued since); a term whose ask is still
    // IN FLIGHT shows `searching` and is settled by that ask's own completion.
    const term = q.trim();
    const held = term.length > 0 ? answers.current.get(term) : undefined;
    if (held !== undefined) {
      setHits(held.items);
      setSearchBoxes(held.mailboxes);
      setTruncated(held.truncated);
      setSearchNextCursor(held.nextCursor ?? null);
      // The cached page stays on screen, but while an ask for this term is still out the window
      // is `searching` — its completion settles this same screen.
      setSearchPhase(pendingTerms.current.has(term) ? "searching" : "done");
      return;
    }
    setHits([]);
    setSearchBoxes([]);
    setTruncated(false);
    setSearchNextCursor(null);
    setSearchPhase(term.length === 0 ? "idle" : pendingTerms.current.has(term) ? "searching" : "local");
  });

  useEffect(() => {
    // The automatic kick — ONLY while the segment is on screen, ONLY from `local` (a failed ask
    // waits for the human retry), ONLY when the local filter found nothing, ONLY once the typing
    // has rested, and ONLY for a term the server has not answered this session. Leaving the
    // segment cancels a pending kick (a dial for a pane no longer visible).
    const term = query.trim();
    if (!active || term.length === 0 || phase !== "ready" || searchPhase !== "local") return;
    if (localKept.length > 0 || answers.current.has(term) || pendingTerms.current.has(term)) return;
    const timer = setTimeout(() => searchServer(term), JUNK_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [active, query, phase, searchPhase, localKept.length, searchServer]);

  const visible = useMemo(() => {
    if (query.trim().length === 0) return localKept;
    const have = new Set(localKept.map(junkKeyOf));
    const off = (h: JunkItemWire) => {
      const state = leaving.get(junkKeyOf(h));
      return state === "held" || (state === "sent" && h.rescue !== "refused");
    };
    return [...localKept, ...hits.filter((h) => !have.has(junkKeyOf(h)) && !off(h))];
  }, [query, localKept, hits, leaving]);

  /** Set below, once the preview's read exists; the rescue calls it through this ref. */
  const rereadAfterMove = useRef<() => void>(() => {});

  /* ── THE RESCUE (both verbs) ───────────────────────────────────────────────────────────── */
  /**
   * THE ROW STAYS AND SAYS WHAT IT IS WAITING FOR. Recorded, not applied: the message is still in
   * Junk when the answer comes back, so removing the row would be this window claiming a move the
   * server has not made. The next read drops it, because by then it really is gone from Junk.
   */
  const markQueued = useStableCallback((key: string) => {
    const stamp = (i: JunkItemWire): JunkItemWire =>
      junkKeyOf(i) === key ? { ...i, rescue: "queued" as const } : i;
    setItems((cur) => cur.map(stamp));
    setHits((cur) => cur.map(stamp));
  });

  const leave = useStableCallback((key: string, state: "held" | "sent" | null) => {
    setLeaving((cur) => {
      const next = new Map(cur);
      if (state === null) next.delete(key);
      else next.set(key, state);
      return next;
    });
  });

  /** The command itself, asked once Undo is gone. Its record goes with the answer: a page that ends before asks again. */
  const send = useStableCallback((press: KeptRescue) => {
    const key = junkKeyOf(press);
    leave(key, "sent");
    setBusy((cur) => new Set(cur).add(key));
    /* One that waited longer than its Undo says its age: what the person decided about the sender since stands over it. */
    const age = Date.now() - press.at;
    const late = age > UNDO_MS + COMMIT_GRACE_MS + 1_000 ? { pressedMsAgo: age } : {};
    const allow = press.allow === null ? {} : { allow: { sender: press.allow, ...late } };
    void wire.rescue(press.mailboxId, press.uid, press.uidValidity, allow).then(
      () => {
        records.done(press);
        setBusy((cur) => { const n = new Set(cur); n.delete(key); return n; });
        markQueued(key);
        rereadAfterMove.current();
      },
      (err: { status?: unknown } | null) => {
        // Answered with a refusal it is over; without an answer the page's own end may have cut the request off.
        records.done(press, !err?.status);
        setBusy((cur) => { const n = new Set(cur); n.delete(key); return n; });
        // The command was not recorded — nothing changed, on either half, and the row is back. ONE sentence,
        // because there is no partial outcome to describe: the allow and the command commit together or not at all.
        leave(key, null);
        toast(t("junkRescueFailed"));
      },
    );
  });

  /* A press another page asked or took back. Where the letter stands now is read before its row comes back: a recorded
     move, or a letter no longer in Junk, keeps it off the list. One this read does not name (it stands on a later page,
     or the mailbox did not answer) was asked when its Undo was over by then, and taken back before. */
  const settleElsewhere = useStableCallback((press: KeptRescue) => {
    const key = junkKeyOf(press);
    const asked = Date.now() - press.at >= UNDO_MS + COMMIT_GRACE_MS;
    void wire.list().then((page) => page, () => null).then((page) => {
      if (undoable.current.has(key) || busy.has(key)) return;
      const now = page?.items.find((i) => junkKeyOf(i) === key);
      const off = now === undefined ? asked || page?.nextCursor === null : now.rescue === "queued";
      if (off) markQueued(key);
      leave(key, off ? "sent" : null);
      moved.current = true;
    });
  });
  const records = useKeptRescues({
    scope: keep?.scope, on: supported && keep?.on === true, undoMs: UNDO_MS + COMMIT_GRACE_MS,
    onHeld: (press) => leave(junkKeyOf(press), "held"),
    onAsk: send,
    onGone: settleElsewhere,
    onExpired: () => toast(t("junkRescueFailed")),
  });
  const claim = records.claim;

  /** Presses whose Undo still stands, by row: the timer that sends each, and what it sends. */
  const undoable = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; press: KeptRescue }>());
  /* A window that goes away sends what it holds: a press is never lost by leaving. */
  useEffect(() => () => {
    const waiting = [...undoable.current.values()];
    undoable.current.clear();
    for (const { timer, press } of waiting) {
      clearTimeout(timer);
      if (claim(press)) send(press);
    }
  }, [send, claim]);

  const rescue = useStableCallback((item: JunkItemWire, opts: { allow?: boolean } = {}) => {
    const key = junkKeyOf(item);
    if (undoable.current.has(key) || busy.has(key)) return;
    leave(key, "held");
    const { mailboxId, uid, uidValidity } = item;
    const press: KeptRescue = { v: "rescue", mailboxId, uid, uidValidity, allow: opts.allow === true ? item.from.address : null, at: Date.now() };
    records.keep(press);
    const timer = setTimeout(() => {
      undoable.current.delete(key);
      if (claim(press)) send(press);
      else settleElsewhere(press);
    }, UNDO_MS + COMMIT_GRACE_MS);
    undoable.current.set(key, { timer, press });
    /* A sender the person's own rule places is let in already: both presses say the place, which the server named. */
    const said = item.place === undefined
      ? t(press.allow === null ? "junkRescueQueued" : "junkRescueQueuedAllowed")
      : t("junkRescueQueuedPlace", { place: placeLabel(item.place) });
    toast(said, {
      action: t("toastUndo"),
      duration: UNDO_MS,
      onAction: () => {
        if (undoable.current.get(key)?.press !== press) return;
        clearTimeout(timer);
        undoable.current.delete(key);
        if (!records.stands(press)) return settleElsewhere(press);
        records.done(press);
        leave(key, null);
        toast(t("junkRescueDismissed"));
      },
    });
  });

  const rescuing = useStableCallback((item: JunkItemWire) => busy.has(junkKeyOf(item)));

  /* A REFUSED COMMAND, CLEARED. The message is still in Junk, so the row stays and only the
     refusal leaves it; the server answers 404 for one another device already cleared. */
  const dismissRescue = useStableCallback((item: JunkItemWire) => {
    const key = junkKeyOf(item);
    const id = item.rescueId;
    if (item.rescue !== "refused" || id === undefined) return;
    setBusy((cur) => new Set(cur).add(key));
    const settle = () => setBusy((cur) => { const n = new Set(cur); n.delete(key); return n; });
    const done = () => {
      settle();
      setDismissedRescues((cur) => new Set(cur).add(id));
      toast(t("junkRescueDismissed"));
    };
    void wire.dismissRescue(id).then(done, (err: unknown) => {
      if (wire.codeOf(err) === "not_found") { done(); return; }
      settle();
      toast(t("junkRescueDismissFailed"));
    });
  });

  /* ── THE ONE-TIME SWEEP OFFER ──────────────────────────────────────────────────────────── */
  const [sweepPhase, setSweepPhase] = useState<JunkSweepControl["phase"]>("unknown");
  const [sharedSweep, shareSweep] = useDisplayChoice<string>("junkSweep", "", (v) => {
    const [ids, count] = v.split(":");
    if (count) durableSet(JUNK_SWEEP_DISMISSED_KEY + ":" + ids, count, "junk.dismissed");
  });
  const [sweepPreview, setSweepPreview] = useState<JunkSweepWire | null>(null);
  const [requesting, setRequesting] = useState(false);
  const [held, setHeld] = useState<JunkHeldControl | null>(null);
  /** The held ids as last answered, joined; `null` before an answer or from a server without them. */
  const heldKey = useRef<string | null>(null);
  const previewAskedAt = useRef<number | null>(null);
  const previewInFlight = useRef(false);
  /** Set once the server accepted a press in this session. */
  const requestedCount = useRef<number | undefined>(undefined);
  /** A press waits for its sweep to finish, then the page is read once: the moved mail is in Junk now. */
  const rereadAfterSweep = useRef(false);

  const absorbPreview = useStableCallback((pv: JunkSweepWire) => {
    setSweepPreview(pv);
    setHeld(pv.held ? { ids: new Set(pv.held.ids), truncated: pv.held.truncated } : null);
    heldKey.current = pv.held ? pv.held.ids.join(",") : null;
    if (rereadAfterSweep.current && !pv.pending) {
      rereadAfterSweep.current = false;
      fetchFirst();
    }
    const total = pv.mailboxes.reduce((n, m) => n + m.candidates, 0);
    if (pv.pending) {
      setSweepPhase("pending");
    } else if (total === 0) {
      // Genuinely empty — "done" only after a press THIS session, else nothing to say.
      setSweepPhase(requestedCount.current !== undefined && !pv.held?.ids.length ? "done" : "none");
    } else if (pv.movable === 0) {
      // Candidates remain and none can move: every mailbox holding them has no Junk folder.
      // Not "empty", not an offer — the stranded rows are named and nothing is pressable.
      setSweepPhase("stranded");
    } else {
      // Offered only when the pile has GROWN past the size it was dismissed at — per account.
      setSweepPhase(pv.confirmationRequired || pv.movable > dismissedAt(pv, sharedSweep) ? "offer" : "none");
    }
  });

  const readPreview = useStableCallback(() => {
    previewAskedAt.current = Date.now();
    previewInFlight.current = true;
    void wire.sweepPreview().then(
      (pv) => { previewInFlight.current = false; absorbPreview(pv); },
      // A failed read makes NO offer: a first one stays `unknown`, a later one keeps what it had.
      () => { previewInFlight.current = false; },
    );
  });

  /* ENTRY: on each rising edge of `active`, `warm` or `keep.on`, the page and the preview are read if never
     asked, after a move, or if the last ask is at least the age old — or stands LATER than the clock
     now shows, which a computer clock put back does — and none is out. An edge, never a
     timer: staying on the segment, or a tab coming back into view, reads nothing. */
  const kept = keep?.on === true;
  const wasActive = useRef(false);
  const wasWarm = useRef(false);
  const wasKept = useRef(false);
  useEffect(() => {
    const entered = (active && !wasActive.current) || (warm && !wasWarm.current) || (kept && !wasKept.current);
    wasActive.current = active;
    wasWarm.current = warm;
    wasKept.current = kept;
    if (!entered) return;
    const now = Date.now();
    const stale = moved.current;
    const due = (at: number | null, inFlight: boolean): boolean =>
      at === null || stale || (!inFlight && (now < at || now - at >= JUNK_FIRST_PAGE_FRESH_MS));
    if (due(listAskedAt.current, listInFlight.current)) fetchFirst(true);
    if (supported && due(previewAskedAt.current, previewInFlight.current)) readPreview();
  }, [active, warm, kept, supported, fetchFirst, readPreview]);

  /* Page one read again under the reader: rows it did not hold go on top, nothing else changes.
     `onFresh` runs when it added one. */
  const topUp = useStableCallback((onFresh: () => void) => {
    // A page-one read still out would replace what this adds: the next beat tries again.
    if (!supported || !pageShown.current || listInFlight.current) return;
    const gen = generation.current;
    void wire.list().then((page) => {
      if (generation.current !== gen) return;
      setItems((cur) => {
        const fresh = freshRows(cur, page.items);
        if (fresh.length === 0) return cur;
        onFresh();
        return [...fresh, ...cur];
      });
    }, () => { /* the next beat or entry reads again */ });
  });

  /* A MOVE: the next entry reads, whatever the age. After the settle both are read in the background
     for that entry to paint; off the segment the list is replaced, on it a letter entering the pile
     is topped up each beat until it is listed, also across a later move that restarts the settle. */
  const readAfterMove = useStableCallback((rising = false) => {
    moved.current = true;
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    const arriving = rising || arrivalPending.current;
    arrivalPending.current = arriving;
    const run = ++settleRun.current;
    const from = heldKey.current;
    let beats = 0;
    let listed = false;
    const arrived = (): void => {
      listed = true;
      if (settleRun.current === run) arrivalPending.current = false;
    };
    const beat = (): void => {
      settleTimer.current = setTimeout(() => {
        settleTimer.current = null;
        beats += 1;
        if (beats === 1 && !onSegment.current) fetchFirst(true);
        // Later beats only while the segment is on screen and the letter is in neither place yet.
        if (beats > 1 && (!onSegment.current || listed || (from === null ? !arriving : heldKey.current !== from))) {
          arrivalPending.current = false;
          return;
        }
        if (arriving && onSegment.current) topUp(arrived);
        if (supported) readPreview();
        // The organizer may file it after this read: the entry still reads.
        moved.current = true;
        if (beats < JUNK_MOVE_SETTLE_BEATS) beat();
        else arrivalPending.current = false;
      }, JUNK_MOVE_SETTLE_MS);
    };
    beat();
  });
  useEffect(() => { rereadAfterMove.current = () => readAfterMove(); }, [readAfterMove]);
  const pile = keep?.moved ?? 0;
  const lastPile = useRef<number | null>(null);
  useEffect(() => {
    // The first key while kept is the baseline the kept read already covers, never a move.
    const before = kept ? lastPile.current : null;
    lastPile.current = kept ? pile : null;
    // The key's high half is the pile's count: a rise is a letter on its way into Junk.
    if (before !== null && before !== pile) readAfterMove(Math.floor(pile / 0x1_0000_0000) > Math.floor(before / 0x1_0000_0000));
  }, [kept, pile, readAfterMove]);
  useEffect(() => () => { if (settleTimer.current !== null) clearTimeout(settleTimer.current); }, []);

  // While a press is outstanding, re-read the preview on a slow beat until the pile is empty
  // (or the beat runs out — the offer then keeps saying "queued", which is still true).
  useEffect(() => {
    // Only while the segment is on screen: leaving pauses the beat, returning resumes it.
    if (!active || sweepPhase !== "pending") return;
    let polls = 0;
    const timer = setInterval(() => {
      polls += 1;
      if (polls > JUNK_SWEEP_POLL_MAX) { clearInterval(timer); return; }
      void wire.sweepPreview().then(absorbPreview, () => { /* keep the last known state */ });
    }, JUNK_SWEEP_POLL_MS);
    return () => clearInterval(timer);
  }, [active, sweepPhase, wire, absorbPreview]);

  const request = useStableCallback((confirmation?: string) => {
    if (requesting || !confirmation || sweepPreview === null || confirmation !== sweepPreview.confirmation) return;
    const count = sweepPreview.movable;
    setRequesting(true);
    void wire.sweepRequest(confirmation).then(
      (pv) => {
        requestedCount.current = count;
        rereadAfterSweep.current = true;
        setRequesting(false);
        absorbPreview(pv);
      },
      (err: unknown) => {
        setRequesting(false);
        if (wire.codeOf(err) === "stale_junk_sweep") {
          setSweepPreview(null);
          setSweepPhase("unknown");
          readPreview();
        } else setSweepPhase("failed");
      },
    );
  });

  const dismiss = useStableCallback(() => {
    // A blocked jar makes the dismissal last the session only, and says so once.
    if (sweepPreview) {
      shareSweep(
        dismissKeyOf(sweepPreview).slice(JUNK_SWEEP_DISMISSED_KEY.length + 1) + ":" + sweepPreview.movable,
      );
    }
    setSweepPhase("none");
  });

  return {
    supported,
    phase,
    items,
    visible,
    mailboxes: boxes,
    nextCursor,
    olderLoading,
    reload,
    loadOlder,
    bodyFor,
    openBody,
    rescue,
    rescuing,
    dismissRescue,
    search: {
      query,
      setQuery,
      phase: searchPhase,
      hits,
      localCount: localKept.length,
      mailboxes: searchBoxes,
      truncated,
      nextCursor: searchNextCursor,
      searchServer: () => searchServer(),
    },
    sweep: {
      phase:
        sweepPhase === "offer" &&
        sweepPreview &&
        !sweepPreview.confirmationRequired &&
        sweepPreview.movable <= dismissedAt(sweepPreview, sharedSweep)
          ? "none"
          : sweepPhase,
      preview: sweepPreview,
      requestedCount: requestedCount.current,
      requesting,
      request,
      dismiss,
    },
    held,
  };
}
