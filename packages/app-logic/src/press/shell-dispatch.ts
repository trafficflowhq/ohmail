"use client";

/**
 * THE SHELL'S DISPATCH SPINE — every press that changes mail leaves the interface through here.
 *
 * One seam rather than a `void engine.mutate(…)` at each verb: the sentence a press raises has to
 * wait for the ANSWER, because the service can refuse, the engine rolls its overlay back, and a
 * sentence written on the next line stands over mail that never moved. The delete and restore
 * windows, the routing window, the organizer's refusal vocabulary and the one armed Undo are the
 * same question asked in different words, so they live together. Lifted out of `AppShell.tsx`
 * unchanged (ARCH-022); it closes over nothing derived from the mirror.
 */
import { reportAction } from "../session/report-events.js";
import type { EngineMessage, EngineMutation } from "@ohmail/wire";
import { useLayoutEffect, useMemo, useRef, type MutableRefObject } from "react";
import {
  deleteIntentKey,
  inverseMutations,
  PRESS_THREW,
  pressVerdict,
  tallyVerdicts,
  undoInOrder,
  type EntityReader,
  type MutationRejectedError,
  type MutationResult,
  type OhmailEngine,
  type PressVerdict,
} from "@ohmail/client-engine";
import { filingVerdict, markReported } from "../engine/filing-report.js";
import { type ToastFn } from "./report.js";
import type { Translator } from "../text/translator.js";
import { readerMoveRefusal, type RosterState } from "../mail-state/mail-state.js";
import { isNothingOrganizes, organizerRefusalOf } from "./organizer-refusal.js";
/* Backspace/Delete → Trash, and the window in which it has not happened yet. See the module. */
import { restoreDispatch, UNDO_MS, useDeleteIntentReplay, useDeleteUndo } from "./delete-undo.js";
/* Move/File/Junk → the mail now, the sender's routing after the window. See the module. */
import { useRoutingUndo } from "./routing-undo.js";
import { usePressWatch, type PressWatch } from "./press-watch.js";
import { useStableCallback } from "./stable-callback.js";
import { markAllReadPress, type MarkAllReadPress, type OfferAtPress } from "./mark-all-read.js";
import { createUndoDoor, type UndoClaim, type UndoToastFn } from "./undo-door.js";
import { sayIfLate } from "./undo-window.js";
import type { ScreenerReleaseWindow } from "./release-window.js";
import type { StorageScope } from "../storage/scope.js";

/**
 * WHAT THE SPINE IS HANDED. Every field is required and none has a default: a forgotten `demo`
 * would leave the replay and the routing window enabled in the fixture world, which is the shape
 * of an absent configuration selecting the live branch. `refreshFacts` has a constant identity (a
 * ref at the provider), and `reader` is the engine's one reader for its life; the seam reads none of
 * it: its press watch asks the engine itself at a change, only while a press waits (`press-watch.ts`).
 */
export interface ShellDispatchInput {
  engine: OhmailEngine;
  reader: EntityReader;
  toast: ToastFn;
  t: Translator;
  /** A folder as the person reads it (`format.ts#placeLabel`), for the sentence that names where mail went back to. */
  placeLabel: (folder: string) => string;
  demo: boolean;
  refreshFacts: () => void;
  /** Whose journals the windows keep their presses in: the scope of the shell's own mount. */
  scope: StorageScope;
}

/**
 * THE VIEW DECIDES WHAT AN UNDO PUTS BACK (`OhboxView` registers it). `ask` runs before the
 * reversal is sent: it answers the row it re-held, or `null` when the person has moved on since
 * the verb. `settle` follows with whether THAT row's reversal took: the cursor comes back on yes,
 * the hold goes on no. `left` answers whether one of these rows was moved on from, so the toast
 * does not say it is back where it was.
 */
export interface UndoLink {
  ask: (ids: readonly string[]) => string | null;
  settle: (id: string, applied: boolean) => void;
  left: (ids: readonly string[]) => boolean;
}

/** The messages a mutation names — what an Undo of it brings back. */
function messageIdsOf(m: EngineMutation): string[] {
  if ("release" in m && m.release) return m.release.messageIds;
  const r = m as { messageId?: unknown; messageIds?: unknown };
  if (typeof r.messageId === "string") return [r.messageId];
  return Array.isArray(r.messageIds) ? r.messageIds.filter((x): x is string => typeof x === "string") : [];
}

type PressOwner = {
  engine: OhmailEngine;
  lifetime: AbortController;
  report?: AbortController;
  filingReport?: AbortController;
  pendingUndo?: UndoClaim;
};

type UndoOwner = {
  engine: OhmailEngine;
  signal: AbortSignal;
  offerSignal?: AbortSignal;
  /** Ends the report's time on the screen, not the act's place in the order. */
  shown?: AbortSignal;
  ready?: () => Promise<boolean>;
  deadline?: number;
  undoDuringFade?: boolean;
  progress?: boolean;
  /** A detail under the sentence, wrapped beside Undo. */
  line?: string;
  /**
   * Whether the success line may be said at all. A group whose reversals were skipped for some
   * sender — superseded, or a creation the wire would not prove — cannot be summed as "all back",
   * and the wording has no other shape for the subset: `false` silences the success line, never the
   * wait or refusal feedback beside it.
   */
  shouldReportSuccess?: () => boolean;
};

/** The longest report an Undo repeats, in characters: about four words. */
const UNDONE_WORDS = 32;

/** A press that stands: applied, or on this client's retry queue to land on the next drive. */
const stands = (v: PressVerdict): boolean =>
  v.kind === "applied" || (v.kind === "queued" && v.wait === "retry");

/** What the shell composes with: the two windows, the four report doors and the armed Undo. */
export interface ShellDispatch {
  fileAndRefresh: <T>(dispatch: Promise<T>) => Promise<T>;
  rosterRef: MutableRefObject<RosterState>;
  deleting: ReturnType<typeof useDeleteUndo>;
  restoring: ReturnType<typeof useDeleteUndo>;
  refusalCopy: { named: (name: string) => string; unknown: () => string; nobody: () => string };
  routing: ReturnType<typeof useRoutingUndo>;
  /** The routing window the Screener's release presses hold their rule change in; absent in the demo. */
  screenerRelease: ScreenerReleaseWindow | undefined;
  /** A sender-sheet press waiting on its backlog pass, told once when it finishes. */
  pressWatch: PressWatch;
  refusalSentence: (err: MutationRejectedError | undefined) => string;
  dispatchPress: (
    mutation: EngineMutation,
    owner?: OhmailEngine,
    onSettled?: (receipt: MutationResult, mutation: EngineMutation) => void,
  ) => Promise<PressVerdict>;
  queuedSentence: (holder: string | null) => string;
  runArmedUndo: () => boolean;
  /** The toast every Undo offer is raised through, so `z` presses what the button presses. */
  undoToast: UndoToastFn;
  /** Reserves the shared key for a write outside the mail mutation seam, for this account only. */
  reserveUndo: () => {
    claim: UndoClaim;
    signal: AbortSignal;
    ownsOffer: () => boolean;
    newest: () => boolean;
    drop: () => void;
  } | null;
  toastWithUndo: (
    sentence: string,
    inverses: readonly EngineMutation[] | (() => EngineMutation[]),
    held?: { cancel?: () => boolean; undone: string | (() => void); skipInversesOnCancel?: boolean },
    claim?: UndoClaim,
    owner?: UndoOwner,
  ) => void;
  /** A deferred observation carries the engine that saw it and offers no success or Undo. */
  mutateAndReport: (
    ...args:
      | [mutation: EngineMutation, okSentence: string | null]
      | [mutation: EngineMutation, okSentence: null, owner: OhmailEngine]
  ) => Promise<boolean>;
  /** Report an acknowledged write and offer only its origin-scoped Undo. */
  mutateAndReportConfirmed: (mutation: EngineMutation, okSentence: string) => void;
  /** Answers how many of the presses stand: applied, or queued to be sent again. */
  mutateSetAndReport: (
    mutations: readonly EngineMutation[],
    /** `null`: a part of a larger press, which reports and is taken back as one. */
    say: ((stood: number) => string | null) | null,
    options?: { undoPartial: boolean },
  ) => Promise<number>;
  /** Mark all read, for every list that offers it. */
  markAllRead: MarkAllReadPress;
  /** Where the Ohbox registers its answer to an Undo — see {@link UndoLink}. */
  undoLink: MutableRefObject<UndoLink | null>;
  /**
   * The letters this seam's own verbs sent away this session (a delete once its window closed, a move to a folder):
   * a tombstone one of them left is this tab's own, never another app's. Read at each call. Every seam this hook
   * makes hands it; a seam a shell assembles of its own parts may not (then nothing reads as this tab's own).
   */
  ownGone?: { has(id: string): boolean };
}

export function useShellDispatch({
  engine,
  toast: show,
  t,
  placeLabel,
  demo,
  refreshFacts,
  scope,
}: ShellDispatchInput): ShellDispatch {
  /* THE ONE UNDO DOOR (`undo-door.ts`), built once over the host's toast. Every sentence below
     goes out through it; only the ones marked `undo` arm `z`. */
  const showLatest = useStableCallback(show);
  const door = useMemo(() => createUndoDoor(showLatest), [showLatest]);
  const toast = door.toast;
  const undoLink = useRef<UndoLink | null>(null);
  /* What this seam's presses moved away itself, for the session: written as the mutation leaves. */
  const movedAway = useRef<Set<string>>(new Set()).current;
  const sentAway = (m: EngineMutation): void => {
    if (m.kind === "message_delete" || m.kind === "move") movedAway.add(m.messageId);
  };
  /* A held window's Undo sends nothing, so it has taken back everything it names. Answers
     whether the person had moved on from one of them (the toast's sentence follows it). */
  const rowsUndone = useStableCallback((ids: readonly string[]): boolean => {
    const mine = undoLink.current?.ask(ids) ?? null;
    if (mine !== null) undoLink.current?.settle(mine, true);
    return mine === null && (undoLink.current?.left(ids) ?? false);
  });
  /**
   * Every filing dispatch goes through here. A filing decision writes `folder_state`; the strip
   * reports the outstanding work from `GET /mailboxes`, which is polled every 30 s and on
   * nothing else — so the sentence after a press was up to thirty seconds stale. A helper rather
   * than a call at each door because there are five doors with five shapes
   * (`test/filing-refresh-on-decision.test.tsx` pins every filing dispatch to it). Chained AFTER
   * the settle, never at the press — a press-time read reports the pre-decision number. A
   * rejection still refreshes: the rolled-back overlay leaves exactly what a fresh read says.
   * `refreshFacts` has a constant identity (a ref at the provider).
   */
  const fileAndRefresh = useStableCallback(function refreshAfter<T>(dispatch: Promise<T>): Promise<T> {
    dispatch.then(refreshFacts, refreshFacts);
    return dispatch;
  });
  /**
   * Delete, with the window in which it has not happened yet — see `delete-undo.ts` for why
   * Undo on this verb is a delayed commit. Declared here, above `presented`, because the held
   * ids are what that projection subtracts: the row leaves every pile on the press, and the
   * mutation that would do that is what the window postpones. The roster rides a ref written in
   * an EFFECT: assigning during render publishes a value a concurrent render may discard — a
   * role that never committed, exposed to a key handler that did. The refusal asks about THIS
   * MESSAGE'S mailbox, never the account (`readerMoveRefusal`); `[mailboxId]` so single and
   * bulk arms are one code path.
   */
  /* THE STATE, not the array. `mailboxes: null` collapses "no probe on this shell" (the desktop,
     the demo) with "the probe has not answered", and those are opposite answers for a write gate
     — see `rosterStateOf`. The resting value is `pending`, which refuses: a shell that HAS a probe
     starts there, and one that has none is corrected by the effect on its first commit. */
  const rosterRef = useRef<RosterState>({ kind: "pending" });
  const deleting = useDeleteUndo({
    scope,
    owner: () => engine.outboxOwner(),
    /* THE FIFTH DOOR, WRAPPED AT THE DEP AND NOT AT THE PRESS. The delete arm below opens a
       window rather than dispatching, so the mutation leaves from `delete-undo.ts` — after the
       undo window closes, and for a selection in a batch. Wrapping the injected dispatcher is
       the only place that covers both, and `test/filing-refresh-on-decision.test.tsx` pins this
       line by name: nothing conflicts here, so a census that only read this file would have gone
       vacuous for `message_delete` instead of red. */
    mutate: (messageId, pressId) =>
      fileAndRefresh(
        engine.mutate({ kind: "message_delete", messageId }, { key: deleteIntentKey(pressId, messageId) }),
      ),
    toast,
    onUndone: rowsUndone,
    copy: {
      pending: t("ohbox.toastMovingToTrash"),
      pendingMany: (count) => t("ohbox.toastMovingToTrashMany", { count }),
      deleted: t("ohbox.toastDeleted"),
      undo: t("screener.toastUndo"),
      undone: t("ohbox.deleteUndone"),
      failed: t("ohbox.deleteFailed"),
      noTrash: t("ohbox.deleteNoTrash"),
      /* THE ONE SENTENCE THIS ROW WAS WAITING FOR — the key has been in both catalogues since the
         202 work and nothing read it, so a reader install's delete kept saying "Deleted". */
      queued: t("screening.deleteQueuedForOrganizer"),
      queuedMany: (count) => t("ohbox.deleteQueuedMany", { count }),
      /* SAID WHEN THE JAR REFUSED THE RECORD — the press acts at once and offers no undo.
         `session` rather than `ohbox`: it is the same sentence the Screener says. */
      noUndo: t("session.noUndoHere"),
      /* THE PLURAL SET, for a press over a selection. Separate sentences rather than one string
         with a number in it: the singular is what the key has said since it shipped, and it stays
         word for word so nothing about the one-message press moves. */
      deletedMany: (count) => t("ohbox.toastDeletedMany", { count }),
      undoneMany: (count) => t("ohbox.deleteUndoneMany", { count }),
      failedMany: (count) => t("ohbox.deleteFailedMany", { count }),
      undoneLeft: t("ohbox.deleteUndoneLeft"),
      undoneLeftMany: (count) => t("ohbox.deleteUndoneLeftMany", { count }),
    },
    /* EVERY mailbox the press touches, asked once. A nullish id becomes `""`, which the predicate
       refuses as an id no roster row carries — the same answer, reached without a second branch
       here that could drift from the one inside it. */
    refusal: (mailboxIds) =>
      readerMoveRefusal(
        rosterRef.current,
        mailboxIds.map((id) => id ?? ""),
        refusalCopy,
      ),
  });
  /**
   * Restore, held the same way the delete is — a second window over the same machinery. Two
   * windows, not one queue: a held delete subtracts from `presented`, a held restore subtracts
   * from the TRASH page, which is off-mirror — one shared held set would make each surface hide
   * the other's rows. The refusal is the same organizer question, asked at the press. The
   * dispatch is `restoreDispatch` over `engine.restoreFromTrash` — NOT `engine.mutate`, which
   * rejects a mutation over a tombstoned row (`delete-undo.ts` has the argument). The toast
   * names the SERVER's answer (`restoreTo` off the response): the origin folder can disappear
   * between the page and the press.
   */
  const restoring = useDeleteUndo({
    scope,
    owner: () => engine.outboxOwner(),
    verb: "restore",
    /* THE DISPATCH RAISES THE PLACE SENTENCE, because that is the one moment the place is known
       — see `restoreDispatch`, where the alternative (a second call at the press) is named as
       the thing that would silently cancel the undo window.
       AND IT SAYS "Restoring", never "Restored": the server's answer is a QUEUED intent
       (`pending`), the mail server performs the move on the organizer's next turn, and the row
       comes back when that landing is observed. The sentence this used to say claimed a
       completed restore seconds before anything had moved, so an outage left the person told
       their mail was back while it sat in Trash. The place is still the server's answer. */
    mutate: (messageId, pressId) =>
      fileAndRefresh(
        restoreDispatch(
          async (id, opts) => {
            const result = await engine.restoreFromTrash(id, opts);
            if (demo && result.state === "restored") await engine.syncOnce();
            return result;
          },
          (restoreTo) => toast(t("trash.toastRestoringTo", { place: placeLabel(restoreTo) })),
          () => toast(t("trash.toastRestoreGone")),
        )(messageId, pressId),
      ),
    toast,
    copy: {
      /* THE PLACE IS NOT KNOWN AT THE PRESS. The window's `deleted` sentence is said the moment
         the row is hidden, and the destination arrives with the server's answer seconds later —
         so this one says what is TRUE then ("Restoring…") and the arm that reads the response
         says where it went. A sentence naming a place before the server has answered would be
         the false-state failure this whole seam exists to avoid. */
      deleted: t("trash.restoring"),
      undo: t("screener.toastUndo"),
      undone: t("trash.toastRestoreUndone"),
      failed: t("trash.toastRestoreFailed"),
      /* THE SAME SENTENCE THE DELETE WINDOW SAYS: a refused jar takes the undo away, not the
         restore. Required by `DeleteUndoCopy` so no window can offer an undo it cannot honour. */
      noUndo: t("session.noUndoHere"),
    },
    refusal: (mailboxIds) =>
      readerMoveRefusal(
        rosterRef.current,
        mailboxIds.map((id) => id ?? ""),
        refusalCopy,
      ),
  });

  /**
   * WHAT A KILLED TAB LEFT BEHIND, finished at the next launch. The other half of the durable
   * record `delete-intents.ts` keeps; without it the journal would grow and nothing would act on
   * it, which is a durable record of nothing. Demo excluded: the fixture world has no server to
   * carry a delete to, and replaying one there would mutate a demo somebody is looking at.
   */
  useDeleteIntentReplay({
    scope,
    liveOwners: () => engine.liveOutboxOwners(),
    /* THROUGH `fileAndRefresh`, LIKE EVERY OTHER FILING DISPATCH: a replayed delete moves mail,
       so the count the filing strip renders is stale until the facts are re-read. */
    /* AND IT IS `replayDelete`, NOT `mutate`: by this launch the row may be gone from the mirror
       because the WINDOW evicted it. The door tells the two absences apart — a tombstone this
       device holds settles with no round trip, anything else asks the mailbox under the press's
       own id, so the re-ask is that press and not a second one. `filing-refresh-on-decision`
       reads this line by the CALL, since no `kind:` literal is left here to find it by. */
    mutate: (messageId, pressId) => fileAndRefresh(engine.replayDelete(messageId, { intentId: pressId })),
    now: () => Date.now(),
    enabled: !demo,
    /* THE MIRROR'S OWN FACT, AWAITED BEFORE ANYTHING IS DISPATCHED. `hydrate()` is single-flight,
       so this coalesces with the sync scheduler's own call and starts no second read; what it
       buys is that a delete replayed at mount is no longer refused by an empty mirror and then
       struck off the journal. Never an interval — see `ReplayEnv.hydrated`. */
    hydrated: () => engine.hydrate(),
    tell: toast,
    /* THE SENTENCE IS RESOLVED FROM THE ROW'S OWN VERB: one journal holds both, and a refused
       restore told in the delete's words would name the opposite of what the person did. */
    copy: {
      retrying: (verb, count) =>
        t(verb === "restore" ? "trash.restoreReplayRetrying" : "ohbox.deleteReplayRetrying", { count }),
      failed: (verb, count) =>
        t(verb === "restore" ? "trash.restoreReplayFailed" : "ohbox.deleteReplayFailed", { count }),
    },
    /* THE RESTORE'S REPLAY, wired only where the transport exists. Omitted, `delete-undo.ts`
       DROPS a stranded restore rather than sending it — never falling through to the delete,
       which would delete the message somebody asked to put back. `trashAvailable()` is the same
       answer the palette row and the chord read, so the surface cannot offer a verb whose
       replay would be dropped. */
    restore: engine.trashAvailable()
      ? (messageId, pressId) =>
          fileAndRefresh(
            /* THE PRESS ID IS THE REPLAY'S WHOLE POINT HERE: this dispatch runs at the next launch
             for a press whose response was lost, so it goes out under that press's own key and
             the server answers it as already applied instead of "not in Trash". */
            restoreDispatch((id, opts) => engine.restoreFromTrash(id, opts))(messageId, pressId),
          )
      : undefined,
  });
  const pressWatch = usePressWatch(engine);
  const refusalCopy = useMemo(
    () => ({
      named: (name: string) => t("screener.readerMoveRefused", { name }),
      unknown: () => t("screener.readerMoveRefusedUnknown"),
      nobody: () => t("screener.readerMoveRefusedNobody"),
    }),
    [t],
  );
  /* A rule can refile mail, so re-read the filing facts once its receipt arrives. */
  const sendRouting = useStableCallback((mutation: EngineMutation) =>
    fileAndRefresh(engine.mutate(mutation)),
  );
  /**
   * THE ROUTING VERBS' OWN WINDOW. Move, File and Junk write a sender's ROUTING, and no rule
   * mutation has a wire inverse — so the mail moves at the press and the rule is HELD for
   * `UNDO_MS`, cancelled by Undo, sent unchanged when the window closes. Demo excluded, for
   * `useDeleteIntentReplay`'s reason.
   */
  const routing = useRoutingUndo({
    scope,
    read: () => engine.verbRead(),
    send: sendRouting,
    followMove: (key) => engine.followMove(key),
    storedMessage: (id) => engine.store.get<EngineMessage>("message", id),
    toast,
    enabled: !demo,
    subscribe: (listener) => engine.subscribe(listener),
    copy: useMemo(
      () => ({
        gone: t("screening.toastRuleSeedGone"),
        notSaved: t("screening.toastRuleNotSaved"),
        expired: (count: number) => t("screening.toastRuleExpired", { count }),
        correction: (key, note) =>
          t(`screening.${key}`, { sender: note.sender, place: note.place, count: note.count }),
      }),
      [t],
    ),
  });

  /**
   * THE REFUSAL, IN THE PERSON'S OWN LANGUAGE. `MutationRejectedError.message` is server English
   * and rendering it puts an untranslated protocol sentence inside a translated interface, so the
   * branch is on `code`. `organized_elsewhere` is the one this seam exists for: a reader install's
   * triage, park and resurface are refused per mailbox, and the holder's name rides the refusal's
   * own details. Anything else — a message that has gone, an outage — gets the sentence that is
   * true of all of them: nothing changed.
   */
  /**
   * What one dispatch answered. A discriminated union rather than an optional refusal: "applied"
   * and "refused for a reason nobody named" are different answers, and an optional field would
   * collapse them the first time a caller read it.
   */
  type PressOutcome = PressVerdict;

  const refusalSentence = useStableCallback((err: MutationRejectedError | undefined): string => {
    if (err?.code !== "organized_elsewhere") return t("ohbox.refusedPress");
    /* THE REFUSAL'S OWN REASON, which the server's decider chose: a holder that stopped is
       `no_organizer`, and naming it as the organizer would send somebody to a machine that stopped. */
    const r = organizerRefusalOf(err);
    if (isNothingOrganizes(r)) return t("ohbox.refusedNobody");
    const name = r?.kind === "outdated" || r?.kind === "elsewhere" ? r.name : null;
    return name ? t("ohbox.refusedOrganized", { name }) : t("ohbox.refusedOrganizedUnknown");
  });

  /**
   * A PRESS IS REPORTED FROM ITS ANSWER — the shell's one dispatch seam.
   *
   * Every verb here used to be `void engine.mutate(…)` with its sentence raised on the next line:
   * the service refused, the engine rolled the overlay back, and the sentence stood over mail that
   * had not changed. So the sentence waits for the outcome. `rolled_back` renders the refusal and
   * answers `false`, which lets a caller withhold the follow-up half of a two-verb press. Nothing
   * is undone here — the overlay is the engine's own, already rolled back by the time this
   * resolves; the interface is simply told the truth about it.
   */
  const dispatchPress = useStableCallback(
    (
      mutation: EngineMutation,
      owner = engine,
      onSettled?: (receipt: MutationResult, mutation: EngineMutation) => void,
    ): Promise<PressOutcome> => {
      if (owner === engine) sentAway(mutation);
      const started = onSettled ? owner.mutate(mutation, { onSettled }) : owner.mutate(mutation);
      return started.then(
        mutation.kind === "triage_set" || mutation.kind === "move" ? filingVerdict : pressVerdict,
        /* `mutate` resolves with a verdict rather than rejecting, so a throw here is this client
         failing — still a press that did nothing, and still owed a sentence. */
        () => PRESS_THREW,
      );
    },
  );

  /**
   * THE SENTENCE A WAIT GETS. `organizer` is a request the SERVER recorded for the install that
   * organizes this mailbox: nothing here advances it and nothing here may report it done — the
   * arm that made this seam say "Done" over a recorded request. `retry` is this client's own
   * outbox, where the optimistic view standing is truthful, so it keeps the caller's sentence.
   */
  const queuedSentence = useStableCallback((holder: string | null): string =>
    holder ? t("ohbox.pressQueuedOrganized", { name: holder }) : t("ohbox.pressQueuedOrganizedUnknown"),
  );

  /** How many of a set are waiting on the ORGANIZER — a retry-queued press keeps the caller's
   *  sentence, because the optimistic view standing is truthful for it. */
  const organizerWaits = (outs: readonly PressVerdict[]): number =>
    outs.filter((o) => o.kind === "queued" && o.wait === "organizer").length;

  /**
   * ONE UNDO FOR EVERY VERB (the 0.20 review) — the toast carries Undo wherever the engine can build
   * the wire's own reversal (`inverseMutations`, read BEFORE the dispatch), and `z` presses the
   * same offer through the one door (`undo-door.ts`), which every held window's Undo is raised
   * through as well. Undo dispatches the inverses through the ordinary seam, so the overlay, the
   * outbox and the refusal vocabulary all apply — never a local state hack. Bounded by `UNDO_MS`,
   * the Screener's own window; a late press takes nothing back and says there is nothing to undo.
   */
  const runArmedUndo = useStableCallback((): boolean => {
    const took = door.press();
    if (!took) toast(t("shortcuts.nothingToUndo"));
    return took;
  });
  /** The way back that is still waiting to leave, or none. */
  const undoing = useRef<Promise<void> | null>(null);
  /** What was taken back, in the words its own report had; a long report leaves the one word. */
  const undoneOf = (report: string): string => {
    const what = report.replace(/[.…]$/u, "");
    return what.length <= UNDONE_WORDS ? t("ohbox.toastUndoneWhat", { what }) : t("ohbox.toastUndone");
  };
  /**
   * AND A ROUTING PRESS TAKES BACK A SECOND THING, which is the one shape an inverse cannot
   * carry: the rule it was about has not been sent yet, so Undo CANCELS it rather than reversing
   * it (`routing-undo.ts`). `held.cancel` answers whether it actually took — a window that has
   * already closed did not, and the sentence must not say "no rule was made" over a rule that
   * was. Both halves ride ONE press, and `z` presses the same offer as the button.
   */
  const toastWithUndo = useStableCallback(
    (
      sentence: string,
      given: readonly EngineMutation[] | (() => EngineMutation[]),
      held?: { cancel?: () => boolean; undone: string | (() => void); skipInversesOnCancel?: boolean },
      claim?: UndoClaim,
      owner?: UndoOwner,
    ) => {
      // Several verbs' reversals name a row's pins more than once: each goes back up once, after the moves.
      const offer = typeof given === "function" ? given : undoInOrder(given);
      if (typeof offer !== "function" && offer.length === 0 && !held) {
        if (claim) door.drop(claim);
        toast(
          sentence,
          owner && { signal: owner.signal, ...(owner.line !== undefined ? { line: owner.line } : {}) },
        );
        return;
      }
      const restored = () => {
        if (typeof held?.undone === "function") held.undone();
        else toast(held?.undone ?? undoneOf(sentence));
      };
      const fire = (cancelled: boolean) => {
        if (owner?.signal.aborted) return;
        const inverses =
          cancelled && held?.skipInversesOnCancel
            ? []
            : typeof offer === "function"
              ? undoInOrder(offer())
              : offer;
        /* Read after the builder: a group whose reversals were skipped is not "all back". */
        const speak = owner?.shouldReportSuccess?.() ?? true;
        if (inverses.length === 0) {
          if (!speak) return;
          if (cancelled && held) restored();
          else toast(t("ohbox.toastUndoExpired"));
          return;
        }
        /* THE VIEW IS ASKED BEFORE THE ROW COMES BACK, so a re-held row lands in New, not Earlier. */
        const mine = undoLink.current?.ask([...new Set(inverses.flatMap(messageIdsOf))]) ?? null;
        void Promise.all(inverses.map((mu) => dispatchPress(mu, owner?.engine))).then((outs) => {
          if (owner?.signal.aborted) return;
          const tally = tallyVerdicts(outs);
          if (mine !== null) {
            undoLink.current?.settle(
              mine,
              inverses.some((mu, i) => messageIdsOf(mu).includes(mine) && stands(outs[i]!)),
            );
          }
          /* THE MAIL CAME BACK. Only a cancel that TOOK may add "and no rule was made" — past the
           window the rule is on its way and the honest sentence is the plain one. */
          // An Undo stands as a press does: applied, or queued for retry and landing on the next drive.
          if (outs.some(stands)) {
            /* A letter another device filed on after the press answers its way back STALE: it did not
               come back, and the plain sentence would claim it did. The refusal tally's own sentence
               says what did not change, for every door that would say the plain one. */
            const notBack = new Set(inverses.flatMap((mu, i) => (stands(outs[i]!) ? [] : messageIdsOf(mu))));
            if (notBack.size > 0) {
              toast(t("ohbox.pressPartlyRefused", { count: notBack.size }));
              return;
            }
            // The mail came back; a group that skipped a sender is not summed as "all back".
            if (speak && held && (cancelled || !held.cancel)) restored();
            else if (speak) toast(undoneOf(sentence));
            return;
          }
          // Every inverse replaced by a newer press for the same thing: that press says the sentence.
          if (outs.length > 0 && tally.silent === outs.length) return;
          if (tally.refused === 0 && organizerWaits(outs) > 0) {
            toast(queuedSentence(tally.holder));
            return;
          }
          toast(refusalSentence(tally.firstRefusal));
        });
      };
      const ready = owner?.ready;
      /* THE RULE IS CUT ONCE, AND EARLY. Cancelling something not yet sent waits for no answer: `z` cuts it
         when it asks, and `take` reads the same answer however the filing replies land. */
      let early: boolean | undefined;
      const cancelHeld = () => (early ??= held?.cancel?.() === true);
      const take = () => {
        if (owner?.signal.aborted) return;
        // Take back the rule before waiting for any filing replies.
        const cancelled = cancelHeld();
        /* The newest act goes back first. Two acts on one letter undo each other, so an older one waits until the
           newer one's way back has left, however late that one's answer comes. */
        const before = undoing.current;
        if (before === null && ready === undefined) {
          fire(cancelled);
          return;
        }
        const mine = (async () => {
          const stood = ready === undefined || (await ready());
          await before;
          if (stood) fire(cancelled);
        })().catch(() => undefined);
        undoing.current = mine;
        void mine.then(() => {
          if (undoing.current === mine) undoing.current = null;
        });
      };
      const deadline = owner?.deadline;
      toast(sentence, {
        action: t("ohbox.undo"),
        undo: true,
        onAction: take,
        ...(held?.cancel ? { atOnce: cancelHeld } : {}),
        progress: owner?.progress,
        duration: deadline === undefined ? UNDO_MS : Math.max(0, deadline - Date.now()),
        ...(deadline !== undefined
          ? { actionDeadline: deadline, undoDuringFade: owner?.undoDuringFade }
          : held?.cancel && typeof offer !== "function" && offer.length > 0
            ? { undoDuringFade: true }
            : {}),
        ...(claim ? { claim } : {}),
        ...(owner ? { signal: owner.offerSignal ?? owner.signal } : {}),
        ...(owner?.shown ? { shown: owner.shown } : {}),
        ...(owner?.line !== undefined ? { line: owner.line } : {}),
      });
    },
  );

  const committedOwner = useRef<PressOwner | null>(null);
  useLayoutEffect(() => {
    const owner: PressOwner = { engine, lifetime: new AbortController() };
    committedOwner.current = owner;
    return () => {
      committedOwner.current = null;
      owner.lifetime.abort();
      owner.report?.abort();
      owner.filingReport?.abort();
      if (owner.pendingUndo) door.drop(owner.pendingUndo);
    };
  }, [door, engine, scope]);
  const reserveUndo = useStableCallback(() => {
    const owner = committedOwner.current;
    if (!owner) return null;
    const claim = door.expect({ replace: true });
    owner.pendingUndo = claim;
    return {
      claim,
      signal: owner.lifetime.signal,
      ownsOffer: () => door.ownsOffer(claim),
      newest: () => door.newest(claim),
      drop: () => {
        if (owner.pendingUndo === claim) delete owner.pendingUndo;
        door.drop(claim);
      },
    };
  });
  /**
   * Park, Later and Resurface are done where the person sees them, so they are reported at the press.
   * Take Undo immediately but send inverses only after the original writes stand.
   */
  const showFilingUndo = (
    sentence: string,
    inverses: readonly EngineMutation[] | (() => EngineMutation[]),
    claim: UndoClaim,
    ready: Promise<boolean>,
  ): ((sentence: string, line?: string) => boolean) | undefined => {
    const owner = committedOwner.current;
    if (!owner) return;
    const report = new AbortController();
    owner.filingReport = report;
    let taken = false;
    void ready.then((stood) => {
      if (!stood) report.abort();
    });
    const deadline = Date.now() + UNDO_MS;
    const offer = {
      engine: owner.engine,
      signal: report.signal,
      deadline,
      ready: () => {
        if (taken) return Promise.resolve(false);
        taken = true;
        return ready;
      },
    };
    toastWithUndo(sentence, inverses, undefined, claim, offer);
    return (corrected, line) => {
      if (taken || report.signal.aborted || !door.ownsOffer(claim)) return true;
      if (Date.now() >= deadline) return false;
      toastWithUndo(corrected, inverses, undefined, claim, { ...offer, line });
      return true;
    };
  };
  const offerAtPress = useStableCallback<OfferAtPress>((sentence, back, ready) =>
    showFilingUndo(sentence, back, door.expect(), ready),
  );
  const markAllRead = useMemo(
    () => markAllReadPress({ engine, t, toast, dispatchPress, refusalSentence, offerAtPress }),
    [engine, t, toast, dispatchPress, refusalSentence, offerAtPress],
  );
  /** The list already shows the letter where the press put it. */
  const showsPile = (mutation: EngineMutation, read: EntityReader): boolean =>
    mutation.kind === "triage_set" &&
    mutation.state !== "none" &&
    read.get<EngineMessage>("message", mutation.messageId)?.triage?.state === mutation.state;

  const mutateAndReport = useStableCallback<ShellDispatch["mutateAndReport"]>(
    (...[mutation, okSentence, owner]) => {
      /* Read before the dispatch — the inverse names the state this press is about to leave.
         Skipped on the silent paths (`okSentence === null`): no toast, nothing to carry Undo. */
      const inverses = okSentence !== null ? inverseMutations(engine.verbRead(), mutation) : [];
      // The undo is armed at the press: a `z` before the answer is kept for its offer (`undo-door.ts`).
      const claim = inverses.length > 0 ? door.expect() : undefined;
      const answered = dispatchPress(mutation, owner);
      const here = owner === undefined || owner === engine;
      const early =
        claim && okSentence !== null && here && showsPile(mutation, engine.verbRead())
          ? showFilingUndo(okSentence, inverses, claim, answered.then(stands))
          : undefined;
      if (okSentence !== null && !early) sayIfLate(answered, () => toast(t("ohbox.pressStillRunning")));
      return answered.then((out) => {
        // A departing engine can finish its queue without reporting over the replacement frame.
        if (owner !== undefined && committedOwner.current?.engine !== owner)
          return out.kind === "silent" || stands(out);
        if (
          claim &&
          (out.kind === "silent" ||
            out.kind === "refused" ||
            (out.kind === "queued" && out.wait === "organizer"))
        ) {
          door.drop(claim, out.kind === "silent");
        }
        // A newer press for the same field replaced this one: it owns the sentence.
        if (out.kind === "silent") return true;
        if (out.kind === "refused") {
          reportAction(mutation.kind);
          toast(refusalSentence(out.refusal));
          markReported(owner ?? engine, [out]);
          return false;
        }
        if (out.kind === "queued" && out.wait === "organizer") {
          toast(queuedSentence(out.holder));
          return false;
        }
        if (okSentence !== null && !early) toastWithUndo(okSentence, inverses, undefined, claim);
        return true;
      });
    },
  );

  const mutateAndReportConfirmed = useStableCallback((mutation: EngineMutation, okSentence: string): void => {
    const owner = committedOwner.current;
    if (owner === null) return;
    const inverses = inverseMutations(owner.engine.verbRead(), mutation);
    const claim = inverses.length > 0 ? door.expect() : undefined;
    if (claim) owner.pendingUndo = claim;
    let answered = false;
    const say = (out: PressVerdict): void => {
      if (answered || committedOwner.current !== owner || (out.kind === "queued" && out.wait === "retry"))
        return;
      answered = true;
      if (claim) {
        if (owner.pendingUndo === claim) delete owner.pendingUndo;
        if (out.kind !== "applied") door.drop(claim, out.kind === "silent");
      }
      if (out.kind === "silent") return;
      owner.report?.abort();
      owner.report = new AbortController();
      const signal = owner.report.signal;
      /* The next report takes this one off the screen; the act keeps its place, so `z` still finds it there. */
      if (out.kind === "applied")
        toastWithUndo(okSentence, inverses, undefined, claim, {
          engine: owner.engine,
          signal: owner.lifetime.signal,
          shown: signal,
        });
      else if (out.kind === "refused") {
        reportAction(mutation.kind);
        toast(refusalSentence(out.refusal), { signal });
      } else if (out.kind === "queued") toast(queuedSentence(out.holder), { signal });
    };
    const settle = (receipt: MutationResult): void => say(pressVerdict(receipt));
    void owner.engine.mutate(mutation, { onSettled: settle }).then(settle, () => say(PRESS_THREW));
  });

  /**
   * THE SAME RULE OVER A SET, and the reason it is not a loop over the one above: a toast per
   * refused message over a selection of forty is not feedback, it is a denial of service on your
   * own screen. So the set speaks ONCE — and it speaks the WHOLE press: a set of seven where
   * three applied and four were refused used to say three and never mention the four, which is
   * better than the count of what was picked and is not yet the truth. What is waiting on the
   * organizer is counted separately again, because nothing has happened to it.
   */
  const mutateSetAndReport = useStableCallback<ShellDispatch["mutateSetAndReport"]>(
    (mutations, report, options) => {
      const say = report ?? (() => null);
      /* One pre-press read for the whole set; the sentence, the count and the undo cover exactly the
         presses that STAND (`stands`), as `mutateAndReport` does for one: a retry-queued press lands
         on the next drive, and an inverse of a refused press would change state it never touched. */
      const preRead = engine.verbRead();
      const inversesOf = mutations.map((mu) => inverseMutations(preRead, mu));
      const claim = report !== null && inversesOf.some((i) => i.length > 0) ? door.expect() : undefined;
      const answered = Promise.all(mutations.map((mu) => dispatchPress(mu)));
      const painted = engine.verbRead();
      const earlySentence =
        claim && mutations.every((mu, i) => inversesOf[i]!.length > 0 && showsPile(mu, painted))
          ? say(mutations.length)
          : null;
      const inversesThatStood = (outs: readonly PressVerdict[]) =>
        outs.flatMap((out, i) => (stands(out) ? inversesOf[i]! : []));
      let filingInverses: EngineMutation[] = [];
      const filingReport =
        claim !== undefined && earlySentence != null
          ? showFilingUndo(
              earlySentence,
              () => filingInverses,
              claim,
              answered.then((outs) => {
                filingInverses = inversesThatStood(outs);
                return filingInverses.length > 0;
              }),
            )
          : undefined;
      return answered.then((outs) => {
        const tally = tallyVerdicts(outs);
        if (tally.refused) {
          const first = mutations[outs.findIndex((out) => out.kind === "refused")];
          if (first) reportAction(first.kind);
          markReported(engine, outs);
        }
        const waiting = organizerWaits(outs);
        const stood = outs.filter(stands).length;
        const whole = tally.refused === 0 && waiting === 0;
        const sentence = stood === 0 && outs.length > 0 ? null : say(stood);
        if (!filingReport && sentence !== null && !whole && options?.undoPartial) {
          // Keep the result and its Undo in one report. A separate notice would replace the offer.
          const parts = [sentence];
          if (tally.refused > 0) parts.push(t("ohbox.pressPartlyRefused", { count: tally.refused }));
          if (waiting > 0) parts.push(t("ohbox.pressPartlyQueued", { count: waiting }));
          const inverses = outs.flatMap((out, i) => (stands(out) ? inversesOf[i]! : []));
          toastWithUndo(parts.join(" "), inverses, undefined, claim);
          return stood;
        }
        if (claim && (sentence === null || !whole)) door.drop(claim, tally.silent === outs.length);
        if (stood === 0 && outs.length > 0) {
          // Every press replaced by a newer one for the same thing: that press says the sentence.
          if (tally.silent === outs.length) return 0;
          if (tally.refused === 0 && waiting > 0) {
            toast(queuedSentence(tally.holder));
            return 0;
          }
          toast(refusalSentence(tally.firstRefusal));
          return 0;
        }
        const detail =
          tally.refused > 0
            ? t("ohbox.pressPartlyRefused", { count: tally.refused })
            : waiting > 0
              ? t("ohbox.pressPartlyQueued", { count: waiting })
              : undefined;
        if (filingReport && sentence !== null) {
          if (stood === outs.length) return stood;
          if (!filingReport(sentence, detail)) toast(sentence, { line: detail });
          return stood;
        }
        if (sentence !== null) {
          if (whole) toastWithUndo(sentence, inversesThatStood(outs), undefined, claim);
          else toast(sentence);
        }
        /* THE PART THAT DID NOT HAPPEN, SAID BESIDE IT. One extra sentence at most, and only
           when the press was partial: a count of what stands is a true number under which four
           refused messages are invisible. */
        if (detail !== undefined) toast(detail);
        return stood;
      });
    },
  );

  /* The Screener's release presses hold their rule change in the routing window, with Move's Undo.
     The cancel names the press by its own id: an offer that outlived its press must find the
     window holding a NEWER decision and leave it be. */
  const cancelRelease = useStableCallback((address: string, id: string) =>
    routing.undo(routing.subjectOf(address), id),
  );
  const restartRelease = useStableCallback((address: string, pressId?: string) =>
    routing.restart(routing.subjectOf(address), pressId),
  );
  const screenerRelease = useMemo<ScreenerReleaseWindow | undefined>(
    () =>
      demo
        ? undefined
        : {
            send: sendRouting,
            hold: routing.holdRelease,
            cancel: cancelRelease,
            restart: restartRelease,
            reserve: reserveUndo,
            toastWithUndo,
            planOver: routing.planOver,
          },
    [
      demo,
      sendRouting,
      routing.holdRelease,
      cancelRelease,
      restartRelease,
      reserveUndo,
      toastWithUndo,
      routing.planOver,
    ],
  );

  return {
    fileAndRefresh,
    rosterRef,
    deleting,
    restoring,
    refusalCopy,
    routing,
    screenerRelease,
    pressWatch,
    refusalSentence,
    dispatchPress,
    queuedSentence,
    runArmedUndo,
    undoToast: toast,
    reserveUndo,
    toastWithUndo,
    mutateAndReport,
    mutateAndReportConfirmed,
    mutateSetAndReport,
    markAllRead,
    undoLink,
    /* A delete is sent from its window, after it closed: the window's own record of what landed. */
    ownGone: { has: (id) => movedAway.has(id) || deleting.landedIds.includes(id) },
  };
}
