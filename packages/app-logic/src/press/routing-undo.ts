"use client";

/**
 * Move, File and Junk, with an Undo in the toast. The press is TWO HALVES and one sentence: the
 * mail moves now through the ordinary `move` (the engine builds that reversal), and the ROUTING —
 * the rule written or retargeted — is a DELAYED COMMIT held by the engine's routing window. Undo
 * puts the mail back and drops the intent in one press; nothing about the routing's wire changes,
 * it is simply sent when the window closes. The window is `UNDO_MS`, imported, never a second
 * number, and `presentAt` shows the named rows where they were filed while the wire waits.
 */

/**
 * THE PLAN IS RE-READ HERE, AT THE COMMIT. `routing-intents.ts` states why the journal may not
 * hold mutations; this is the other half of it — the same ladder the press used, asked again of
 * the mirror as it is now. Its three answers are each said rather than swallowed: the seed
 * message is gone, the rule is already standing (the ladder writes nothing), or the rule was
 * written and the server had something to say about it.
 */

import type {
  EngineMessage,
  EngineMutation,
  Folder,
  RuleEntity as RuleDTO,
  ScreenDest,
} from "@ohmail/wire";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  FOLDER_OF_VIEW,
  LANDING_HOLD_MS,
  createLandingHold,
  createRoutingWindow,
  outrankCoveringDomains,
  planScreenCommit,
  SCREEN_SHOWN_MAX,
  routingIntentsKey,
  routingSubject,
  type EntityReader,
  type OhmailEngine,
  type JarIntent,
  type MutationRejectedError,
  type MutationStatus,
  type ReleaseIntent,
  type RoutingIntent,
  type RoutingOpen,
  type ScreenIntent,
  type TabWindows,
} from "@ohmail/client-engine";
import { createIntentWindows, intentWindowsChannel } from "./intent-windows.js";
import { localStorageDoor } from "../storage/durable.js";
import { usePinnedScope, type StorageScope } from "../storage/scope.js";
import type { ShellDispatch } from "./shell-dispatch.js";
import { UNDO_MS } from "./undo-window.js";
import {
  planScreeningChange,
  releaseCommit,
  screeningToast,
  senderScreening,
  worstStatus,
  type ScreeningPlan,
  type ScreeningToastKey,
} from "./sender-screening.js";

import { browserOffline, queuedWaitOf } from "./queued-sentence.js";
import { writtenRuleIds } from "./press-verdict.js";

export { UNDO_MS };

/**
 * ENOUGH OF THE PRESS TO CORRECT ITS OWN SENTENCE, and no more. The press-time toast is the
 * optimistic one (`screeningToast(plan, null)`) because the rule has not been sent yet; when the
 * window closes and the server refuses or defers, the window owes the correction, and a
 * correction takes the same placeholders the sentence took. Held in memory beside the open
 * window and never journalled: a press replayed at the next launch has no toast to correct, and
 * writing a reader's correspondents into `localStorage` to phrase one would be the wrong trade.
 */
export interface RoutingNote {
  sender: string;
  place: string;
  count: number;
}

/** The sentences this module raises. Resolved by the caller, so the catalogue is read once. */
export interface RoutingUndoCopy {
  /**
   * The seed message left the mirror before the window closed, so the ladder cannot be asked
   * about it. Said rather than dropped: the reader was promised a rule.
   */
  gone: string;
  notSaved?: string;
  /** A press that died of age while the app was closed — said, never swept in silence. */
  expired: (count: number) => string;
  /** The server's own answer, when it differs from what the press said. */
  correction: (key: ScreeningToastKey, note: RoutingNote) => string;
}

/** A Screener release — Allow, Not spam, back to Waiting — whose mail already moved. */
export interface ReleasePressInput {
  id: string;
  /** A message of the sender's the press was made on. */
  seedId: string;
  address: string;
  /** The pile released from, as a folder: Screened out or Quarantine. */
  from: Folder;
  dest: ReleaseIntent["dest"];
  /** The messages the press moved, shown at `dest` while the window runs. */
  messageIds: readonly string[];
  /** The rule change's answers, handed back to the press. */
  after: (results: readonly RoutingSendResult[]) => void;
  /**
   * THE ACTUAL MUTATIONS and a promise for their ordered answers, handed over SYNCHRONOUSLY at
   * dispatch start — before anything is awaited — so the holder of this press can pair each write
   * with its answer and wait on the answers without re-sending anything. An empty plan settles
   * empty: the promise resolves with no answers, and no write is ever claimed.
   */
  onSend?: (mutations: readonly EngineMutation[], answers: Promise<readonly RoutingSendResult[]>) => void;
  /** This press was replaced by a newer decision for the same sender: it will never be sent. */
  onSuperseded?: () => void;
}

/** One routing press, as the shell hands it over. */
export interface RoutingPressInput {
  /** A press id — minted per press, and the id the coordinator names it by. */
  id: string;
  /** The message the plan was seeded from, and the address it was about. */
  seedId: string;
  address: string;
  /** Where the press files, in the planner's vocabulary. */
  dest: ScreenDest;
  /**
   * The messages this press NAMED, shown at `dest` while the window runs — the ids the caller
   * pressed on, never the sender's whole backlog: the overlay is a promise about what the press
   * did, and promising more than it did is the defect it exists to prevent.
   */
  messageIds: readonly string[];
  /** The placeholders a correction would take. */
  note: RoutingNote;
}

/** Keep each receipt beside its inverse. A later press can replace the rule before this Undo is taken. */
export function trackScreenMoves(
  receipts: readonly Promise<RoutingSendResult>[],
  inverses: readonly EngineMutation[][],
  subject: string,
  pressId: string,
  undo: (subject: string, id: string) => boolean,
  update: (confirmed: number, pending: number, queued: number) => void,
) {
  const accepted = new Set<number>();
  let confirmed = 0;
  let queued = 0;
  let pending = receipts.length;
  let taken = false;
  const settled = Promise.all(receipts.map(async (receipt, index) => {
    const status = await receipt.then((answer) => answer.status, () => "rolled_back");
    // A locally queued write still needs its counter-write, but has not moved on the server.
    if (status === "confirmed" || status === "queued") accepted.add(index);
    if (status === "confirmed") confirmed++;
    if (status === "queued" || status === "awaiting_organizer") queued++;
    pending--;
    if (!taken) update(confirmed, pending, queued);
  }));
  return {
    cancel: () => {
      taken = true;
      return undo(subject, pressId);
    },
    ready: async () => { await settled; return true; },
    reverse: () => inverses.flatMap((group, index) => accepted.has(index) ? group : []),
  };
}

/** Whose press it is: an address, or everyone at its domain. */
export interface PressedSubject {
  address: string;
  scope?: ScreenIntent["scope"];
}

/** Replace only our own report, keeping the original deadline even when a reply is slow. */
export function offerScreenMoves(
  press: Pick<ShellDispatch, "routing" | "toastWithUndo" | "reserveUndo">,
  engine: OhmailEngine,
  subject: PressedSubject,
  id: string,
  receipts: readonly Promise<RoutingSendResult>[],
  inverses: readonly EngineMutation[][],
  line: (confirmed: number, pending: number, queued: number) => string,
  undone: string,
  withoutUndo?: (message: string) => void,
) {
  const reservation = withoutUndo ? null : press.reserveUndo();
  const deadline = Date.now() + UNDO_MS;
  const tracked = trackScreenMoves(receipts, inverses, press.routing.subjectOf(subject.address, subject.scope), id, press.routing.undo,
    (confirmed, pending, queued) => {
      if (Date.now() >= deadline || reservation?.signal.aborted || (reservation && !reservation.ownsOffer())) return;
      offer(line(confirmed, pending, queued));
    });
  function offer(message: string) {
    if (withoutUndo) {
      withoutUndo(message);
      return;
    }
    press.toastWithUndo(message, tracked.reverse, { cancel: tracked.cancel, undone }, reservation?.claim,
      reservation ? { engine, signal: reservation.signal, ready: tracked.ready, deadline } : undefined);
  }
  offer(line(0, receipts.length, 0));
}

/** Reserve the rest of a short report for the result and destination. */
export function reportSender(name: string): string {
  const letters = Array.from(name.trim());
  if (letters.length <= 10) return name.trim();
  const first = name.trim().split(/\s+/u)[0]!;
  return Array.from(first).length <= 10 ? first : letters.slice(0, 9).join("") + "…";
}

/** What a sender-sheet press's commit answered, handed to the press that made it. */
export interface ScreenCommitOutcome {
  /** The worst answer among the rule writes, `null` when there were none. */
  worst: MutationStatus | null;
  moved: number;
  results: readonly RoutingSendResult[];
  mutations: readonly EngineMutation[];
  /** Rules the step showed that changed or went inside the window — left as they are. */
  changed: readonly string[];
}

export type RoutingSendResult = {
  status: MutationStatus; entityId?: string; queuedWith?: { name: string | null };
  /**
   * THE PROOF a rule CREATE minted a new row — true on the 201 alone, false on the 200, absent on
   * anything else. See `MutationResult.ruleCreated`: the one evidence that separates a new rule
   * from an existing one, and the only thing that licenses deleting one.
   */
  ruleCreated?: boolean;
  /** The decision was accepted for another install to carry out — reached the wire, but the act has
   * not happened, so this is NOT a confirmation the rule took effect. */
  pendingWith?: { name: string | null } | null;
  /** The refusal, where the server named one (`own_address` has its own sentence). */
  error?: MutationRejectedError;
  /** A queued try the server answered with a failure — see `queued-sentence.ts`. */
  serverFailed?: true;
};

/**
 * ONE RELEASE PRESS'S COMMIT, dispatched: the entry is taken and deleted BEFORE anything is awaited,
 * so a replacement or an Undo landing while the sends are in flight never finds a half-dispatched
 * entry to notify twice. The observer is handed the ACTUAL mutations with a promise for their
 * ordered answers SYNCHRONOUSLY, before anything is awaited; `after` is called once on settlement.
 * Each send catches its own rejection as a rolled-back answer, so the answers promise settles even
 * when the wire refuses — `ready` can never hang or reject on it. A replayed press has nobody to
 * hand its answer to, as a replayed Move has none, and settles the same way.
 */
const dispatchRelease = async (
  releases: Map<string, ReleasePressInput>,
  send: (m: EngineMutation) => Promise<RoutingSendResult>,
  mutations: readonly EngineMutation[],
  id: string,
): Promise<void> => {
  const entry = releases.get(id);
  releases.delete(id);
  const answers = Promise.all(
    mutations.map((m) => send(m).catch((): RoutingSendResult => ({ status: "rolled_back" }))),
  );
  entry?.onSend?.(mutations, answers);
  const results = await answers;
  entry?.after?.(results);
};

/** A sender-sheet press: the v2 intent's answers, and the press's own in-memory follow-up. */
export interface ScreenPressInput extends RoutingPressInput {
  /** Everyone at the address's domain; absent, the address alone. */
  scope?: ScreenIntent["scope"];
  makeRule: boolean;
  applyRetro: boolean;
  resolution: "remove" | "keep";
  shown: { id: string; fp: string }[];
  /** The mail half already dispatched; the commit's reading waits for every one to settle. */
  moves: readonly Promise<RoutingSendResult>[];
  moveMessageId?: string;
  /** Said once the rules are answered and the moves settled. Absent for a replayed press. */
  after?: (outcome: ScreenCommitOutcome) => void;
}

export interface RoutingUndo {
  /** Hold one press. Answers whether an Undo may be offered over it. */
  hold: (press: RoutingPressInput) => RoutingOpen;
  /** Hold one sender-sheet press as a v2 intent in the screen jar. */
  holdScreen: (press: ScreenPressInput) => RoutingOpen;
  /** Hold one Screener release's rule change as a v4 intent in the release jar. */
  holdRelease: (press: ReleasePressInput) => RoutingOpen;
  /** The subject a press is about — what {@link RoutingUndo.undo} takes. */
  subjectOf: (address: string, scope?: ScreenIntent["scope"]) => string;
  /** Take the press on this subject back: the intent is dropped, nothing was sent. */
  undo: (subject: string, pressId?: string) => boolean;
  /** Keep the projection for the letters this press still stands over. */
  retainMessages: (subject: string, pressId: string, ids: ReadonlySet<string>) => void;
  /** Start this subject's window again from now, when its offer reaches the screen. A `pressId`
   *  names the press the offer means; a mismatch is refused before anything is disarmed. */
  restart: (subject: string, pressId?: string) => boolean;
  /** Where held presses are showing their mail — composed into the presentation reader. */
  places: ReadonlyMap<string, Folder>;
  /** The rules a commit plans over (`pressRules`), set by the shell's verbs; unset, the local rows. */
  planOver: { current: ((reader: EntityReader) => readonly RuleDTO[]) | null };
}

export interface RoutingUndoDeps {
  /** The mirror, read at the COMMIT — never a reader captured when the press was made. */
  read: () => EntityReader;
  /** The surface's filing dispatch. One mutation, one answer. */
  send: (m: EngineMutation) => Promise<RoutingSendResult>;
  toast: (sentence: string) => void;
  copy: RoutingUndoCopy;
  followMove?: (key: string) => Promise<MutationStatus> | undefined;
  storedMessage?: (id: string) => EngineMessage | undefined;
  /**
   * THE CROSS-TAB COORDINATOR, and the hook BUILDS ITS OWN unless a test hands one in. Not a
   * prop from the shell: a memoized value handed to a hook that keeps memoized closures is
   * pinned by their frame for as long as they live, which is the mechanism the render-scope
   * census exists to refuse. Absent here AND in the browser means one window per device, said.
   */
  windows?: TabWindows | undefined;
  /**
   * WHOSE journal and channel the window keeps: the scope its mount hands in, kept from its first render. A press,
   * its claim, the boot replay and a commit that lands after the mount is gone all name it.
   */
  scope: StorageScope;
  windowMs?: number;
  now?: () => number;
  /** `false` on a surface with no server to carry a rule to — the demo. */
  enabled?: boolean;
  /** The engine's change feed: a committed press's held rows are re-read on each change. */
  subscribe?: (listener: () => void) => () => void;
}

const samePlaces = (a: ReadonlyMap<string, Folder>, b: ReadonlyMap<string, Folder>): boolean =>
  a.size === b.size && [...a].every(([id, f]) => b.get(id) === f);

const NO_PLACES: ReadonlyMap<string, Folder> = new Map();

/**
 * THE SHELL'S BINDING — the window behind a memo, the overlay as React state, and the two places
 * a held press may not simply evaporate (`useDeleteUndo`'s shape, and for its reasons).
 */
export function useRoutingUndo(deps: RoutingUndoDeps): RoutingUndo {
  const [places, setPlaces] = useState<ReadonlyMap<string, Folder>>(NO_PLACES);
  /* THE DEPS ARE READ THROUGH A REF, never closed over: `toast`, `copy` and `send` change
     identity on most renders, and rebuilding the window would drop every armed timer — a press
     silently un-filed by an unrelated re-render. */
  const latest = useRef(deps);
  latest.current = deps;
  const owner = useRef(usePinnedScope(deps.scope));
  /** The press's own note, for the correction. Keyed by press id, dropped when it settles. */
  const notes = useRef(new Map<string, RoutingNote>());
  /**
   * The plan the commit just built, handed from `plan` to `dispatch`. They run back to back
   * inside one commit, so this is a hand-off and not state: re-planning in both would ask the
   * mirror twice and could answer twice. `null` is the seed-is-gone answer, told apart from
   * "the ladder had nothing to write".
   */
  const built = useRef(new Map<string, ScreeningPlan | null>());
  /** A sender-sheet press's commit plan and its in-memory half, by press id. */
  const screens = useRef(new Map<string, { changed: string[]; press?: ScreenPressInput }>());
  /** A release's in-memory half, by press id: whom its answer is handed back to, and the observers
   *  the dispatch start and a replacement must notify. */
  const releases = useRef(new Map<string, ReleasePressInput>());
  /**
   * A SHEET PRESS'S LANDING, HELD PAST THE WINDOW: the rows its rule's walk will file stay at the
   * place until they are filed, the walk reads done, the write is refused or undone, or the hold's
   * TTL ends (`landing-hold.ts`). The window's own open set is shown beside it.
   */
  const landingHold = useMemo(() => createLandingHold(), []);
  const openPlaces = useRef<ReadonlyMap<string, Folder>>(NO_PLACES);
  const clock = (): number => (latest.current.now ?? Date.now)();
  const planOver = useRef<((reader: EntityReader) => readonly RuleDTO[]) | null>(null);
  /** A commit's rule writes, lifted over the list it planned over, as the engine lifts over its own rows. */
  const liftedOver = (over: readonly RuleDTO[] | undefined, writes: readonly EngineMutation[]): EngineMutation[] =>
    over ? writes.map((w) => outrankCoveringDomains(over, w)) : [...writes];
  const recompute = useCallback((): void => {
    const held = landingHold.size() === 0 ? null : landingHold.placesFor(latest.current.read(), clock()).places;
    let next: ReadonlyMap<string, Folder> = openPlaces.current;
    if (held && held.size > 0) {
      const merged = new Map(held);
      for (const [id, f] of openPlaces.current) merged.set(id, f);
      next = merged;
    }
    setPlaces((prev) => (samePlaces(prev, next) ? prev : next.size === 0 ? NO_PLACES : next));
  }, [landingHold]);

  /**
   * ONE COORDINATOR, ON ITS OWN CHANNEL. The journal is per ORIGIN, so a second tab's launch
   * would otherwise commit a press this one is counting down and leave its Undo reporting
   * success over a written rule. The channel is the Screener's SUFFIXED: a `BroadcastChannel`
   * reaches every other channel object in the document, so two coordinators sharing a name would
   * each answer the other's roll-call with rows it never heard of.
   */
  const coordinator = useMemo<TabWindows | undefined>(
    () => latest.current.windows
      ?? (typeof BroadcastChannel === "undefined"
        ? undefined
        : createIntentWindows({ channel: `${intentWindowsChannel(owner.current)}.routing` })),
    [],
  );

  const followMove = async (intent: ScreenIntent): Promise<MutationStatus> => {
    const receipt = intent.moveKey && latest.current.followMove?.(intent.moveKey);
    if (receipt) return receipt;
    // Only the stored row is evidence. An optimistic overlay can still roll back.
    const message = latest.current.storedMessage?.(intent.moveMessageId ?? intent.seedId);
    return message && (message.physicalFolder ?? message.folder) === FOLDER_OF_VIEW[intent.dest]
      ? "confirmed" : "rolled_back";
  };
  const accepted = (status: MutationStatus) => status === "confirmed" || status === "awaiting_organizer";
  const window_ = useMemo(() => createRoutingWindow<JarIntent>({
    door: localStorageDoor("routing.intents"),
    key: routingIntentsKey(owner.current),
    windowMs: latest.current.windowMs ?? UNDO_MS,
    ...(coordinator ? { windows: coordinator } : {}),
    ...(latest.current.now ? { now: () => latest.current.now!() } : {}),

    /* The press this one replaced: take its release entry and delete it, then notify — the holder
       marks that press superseded, and it is never sent. A non-release press has no entry here. */
    onSuperseded: (prior) => {
      if (prior.v !== 4) return;
      const entry = releases.current.get(prior.id);
      if (!entry) return;
      releases.current.delete(prior.id);
      entry.onSuperseded?.();
    },

    recoverMove: (intent) => followMove(intent).then(accepted, () => false),
    moveRefused: (intent) => {
      const press = screens.current.get(intent.id)?.press;
      screens.current.delete(intent.id);
      notes.current.delete(intent.id);
      if (!press) {
        latest.current.toast(latest.current.copy.notSaved ?? latest.current.copy.gone);
        return;
      }
      void press.moves[0]?.then(({ status }) => {
        press.after?.({ moved: 0, worst: status, mutations: [], results: [], changed: [] });
      });
    },
    plan: (i) => {
      /* A RELEASE RE-READS THE RULES HOLDING THE SENDER WHERE THEY WERE SHOWN. */
      if (i.v === 4) return releaseCommit(latest.current.read(), i);
      /* A SENDER-SHEET PRESS RE-PLANS THROUGH THE ONE COMMIT PLANNER, its answers riding the
         intent: the ladder, and a shown rule removed only while it is as shown. */
      const read = latest.current.read();
      const over = planOver.current?.(read);
      if (i.v === 2) {
        const out = planScreenCommit(read, i, over);
        screens.current.set(i.id, { ...screens.current.get(i.id), changed: out.changed });
        return liftedOver(over, out.writes);
      }
      /* SENDER SCOPE AND NO RETRO — `planMoveToPlace`'s own arguments, because this IS that
         press, asked again of the mirror as it now is. */
      const sender = senderScreening(read, i.seedId, i.address, undefined, over);
      if (!sender) { built.current.set(i.id, null); return []; }
      /* Only the sender rule was held. Mail that is waiting now keeps its own Screener decision. */
      const plan = planScreeningChange(sender, i.dest, "sender", true, false, "leave");
      built.current.set(i.id, plan);
      return liftedOver(over, plan.ruleMutations);
    },

    dispatch: async (mutations, i) => {
      if (i.v === 4) {
        await dispatchRelease(releases.current, latest.current.send, mutations, i.id);
        return;
      }
      if (i.v === 2) {
        const held = screens.current.get(i.id);
        screens.current.delete(i.id);
        notes.current.delete(i.id);
        const moves = await Promise.allSettled(held?.press?.moves ?? []);
        const results = await Promise.all(mutations.map((m) => latest.current.send(m)));
        const outcome: ScreenCommitOutcome = {
          moved: moves.filter(
            (answer) => answer.status === "fulfilled" && answer.value.status === "confirmed",
          ).length,
          worst: worstStatus(results),
          results,
          mutations,
          changed: held?.changed ?? [],
        };
        landingHold.settle(i.id, { worst: outcome.worst, ruleIds: writtenRuleIds(mutations, results) });
        recompute();
        if (held?.press?.after) { held.press.after(outcome); return; }
        // A replayed press has nobody to read its answer back to; a refusal is still said.
        if (outcome.worst === "rolled_back") latest.current.toast(latest.current.copy.gone);
        return;
      }
      const plan = built.current.get(i.id);
      const note = notes.current.get(i.id);
      built.current.delete(i.id);
      notes.current.delete(i.id);
      if (plan === null) { latest.current.toast(latest.current.copy.gone); return; }
      if (plan === undefined) return;
      const results = await Promise.all(mutations.map((m) => latest.current.send(m)));
      /**
       * THE WINDOW SPEAKS ONLY FOR THE SERVER, and `confirmed` is not something to say. The press
       * raised its sentence long ago; what it cannot have said is what the server did with the
       * rule seconds later — refused it, queued it here, or recorded it for the organizing
       * install — so those three, and only those, earn a second sentence.
       */
      /* Keyed on the STATUS and never on the sentence: the commit re-plans, and a re-plan's key
         legitimately differs from the press's (the press moved mail this plan does not carry), so
         comparing the two words raised a correction after every ordinary success. */
      const worst = worstStatus(results);
      if (worst === null || worst === "confirmed" || worst === "superseded") return;
      const key = screeningToast(plan, worst, 0, queuedWaitOf(results, browserOffline()));
      if (note) latest.current.toast(latest.current.copy.correction(key, note));
    },

    onPending: (openIntents) => {
      const next = new Map<string, Folder>();
      for (const i of openIntents) {
        const folder = FOLDER_OF_VIEW[i.dest];
        if (!folder) continue;
        for (const id of i.messageIds) next.set(id, folder);
      }
      openPlaces.current = next;
      recompute();
    },
  }), [coordinator]);

  /* THE HELD ROWS ARE RE-READ ON EVERY ENGINE CHANGE, and once past the TTL: a row filed or moved
     leaves, a walk read done returns the rest to where they are. Nothing to do while nothing is held. */
  useEffect(() => {
    // Read once, at mount: the engine is the shell's for its whole life.
    const subscribe = latest.current.subscribe;
    if (!subscribe) return undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const reread = (): void => {
      recompute();
      if (timer === null && landingHold.size() > 0) {
        timer = setTimeout(() => { timer = null; reread(); }, LANDING_HOLD_MS + 1000);
      }
    };
    const off = subscribe(() => { if (landingHold.size() > 0) reread(); });
    return () => { off(); if (timer !== null) clearTimeout(timer); };
  }, [landingHold, recompute]);

  /**
   * LEAVING COMMITS, and the boot finishes what a killed tab started. `pagehide` rather than
   * `beforeunload` for `useDeleteUndo`'s reason; whatever it does not get out is replayed here at
   * the next launch — committed if its window elapsed, resumed with the time it had left if not,
   * skipped if another tab owns it, and REPORTED if it died of age.
   */
  const replayed = useRef(false);
  const enabled = deps.enabled ?? true;
  useEffect(() => {
    if (enabled && !replayed.current) {
      replayed.current = true;
      void window_.replay((latest.current.now ?? Date.now)()).then((seen) => {
        if (seen.expired.length > 0) {
          latest.current.toast(latest.current.copy.expired(seen.expired.length));
        }
      });
    }
    const commitAll = (): void => { window_.flush(); };
    globalThis.window?.addEventListener("pagehide", commitAll);
    return () => {
      globalThis.window?.removeEventListener("pagehide", commitAll);
      commitAll();
    };
  }, [window_, enabled]);

  return {
    places,
    planOver,
    subjectOf: useCallback(
      (address: string, scope: ScreenIntent["scope"] = "sender") => routingSubject({ scope, address }), [],
    ),
    holdScreen: useCallback((press: ScreenPressInput): RoutingOpen => {
      const intent: ScreenIntent = {
        v: 2,
        verb: "screen",
        id: press.id,
        seedId: press.seedId,
        address: press.address,
        scope: press.scope ?? "sender",
        dest: press.dest,
        messageIds: [...press.messageIds],
        makeRule: press.makeRule,
        applyRetro: press.applyRetro,
        resolution: press.resolution,
        shown: press.shown.slice(0, SCREEN_SHOWN_MAX),
        at: (latest.current.now ?? Date.now)(),
      };
      const single = press.moves.length === 1 ? press.moves[0] : undefined;
      if (single && press.moveMessageId) intent.moveMessageId = press.moveMessageId;
      const settled = single?.then(async (answer) => answer.status === "queued"
        ? { status: await followMove({ ...intent, moveKey: intent.id }) } : answer)
        .catch(() => ({ status: "rolled_back" as const }));
      const confirmed = settled?.then(({ status }) => {
        if (accepted(status)) return true;
        // Keep reader navigation Undo, but remove the failed projection immediately.
        landingHold.settle(press.id, { worst: "rolled_back", ruleIds: [] });
        window_.retainMessages(routingSubject(intent), press.id, new Set());
        recompute();
        return false;
      });
      screens.current.set(press.id, { changed: [], press: settled ? { ...press, moves: [settled] } : press });
      const place = FOLDER_OF_VIEW[press.dest];
      const read = latest.current.read();
      landingHold.hold({
        pressId: press.id, subject: routingSubject(intent), place: place!, at: intent.at,
        rows: place ? press.messageIds.flatMap((id) => {
          const m = read.get<EngineMessage>("message", id);
          return m ? [{ id, from: m.physicalFolder ?? m.folder }] : [];
        }) : [],
      });
      return window_.open(intent, confirmed);
    }, [window_, landingHold, recompute]),
    holdRelease: useCallback((press: ReleasePressInput): RoutingOpen => {
      const intent: ReleaseIntent = {
        v: 4,
        verb: "release",
        id: press.id,
        seedId: press.seedId,
        address: press.address,
        scope: "sender",
        from: press.from,
        dest: press.dest,
        messageIds: [...press.messageIds],
        at: (latest.current.now ?? Date.now)(),
      };
      releases.current.set(press.id, press);
      const out = window_.open(intent);
      if (!out.held) releases.current.delete(press.id);
      return out;
    }, [window_]),
    hold: useCallback((press: RoutingPressInput): RoutingOpen => {
      const intent: RoutingIntent = {
        v: 1,
        id: press.id,
        seedId: press.seedId,
        address: press.address,
        scope: "sender",
        dest: press.dest,
        messageIds: [...press.messageIds],
        at: (latest.current.now ?? Date.now)(),
      };
      notes.current.set(press.id, press.note);
      const out = window_.open(intent);
      /* A press the jar refused has already been sent and its note consumed; clearing it here is
         the belt for a dispatch that threw before it could — a map that only grows is a leak
         with a reader's correspondent in it. */
      if (!out.held) notes.current.delete(press.id);
      return out;
    }, [window_]),
    undo: useCallback((subject: string, pressId?: string) => {
      /* The press this undo takes back: the one it names, or — for a caller that names none —
         the single press the window holds over this subject. A cancelled press's entry in the
         releases map goes with it; a map that only grows is a leak with a reader in it. */
      const taken = pressId ?? window_.pending().find((intent) => routingSubject(intent) === subject)?.id;
      const out = window_.undo(subject, pressId);
      if (out && taken !== undefined) releases.current.delete(taken);
      if (out || pressId === undefined) {
        landingHold.drop(subject);
        recompute();
      }
      return out;
    }, [window_, landingHold, recompute]),
    retainMessages: useCallback((subject: string, pressId: string, ids: ReadonlySet<string>) => {
      window_.retainMessages(subject, pressId, ids);
    }, [window_]),
    restart: useCallback((subject: string, pressId?: string) => window_.restart(subject, pressId), [window_]),
  };
}
