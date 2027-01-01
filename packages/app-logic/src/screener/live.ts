/**
 * THE SCREENER'S ONE MODEL OVER THE MAIL GROUND, AND WHAT RUNS BESIDE IT: the model's input assembled from the
 * engine and the ground's own contexts (the consent row, the partition, the presented mirror, the mail state), the
 * one call of `useScreenerModel` a frame makes, and the one call each of the suggestion run and of the Junk window,
 * each over its host's own wire or `"none"`. It takes the frame's press seam, the pinned scope, the words, the two
 * wires and where the frame stands as arguments, because this package cannot read the frame.
 *
 * Called ONCE a mounted frame, by the ground's mount, above every pane: the queue's count, each decision's commit
 * timer and its Undo window live in the model, what was bought lives in the run and the Junk folder's page in the
 * window, so they live for the frame's life and end once. Never called by a pane, a place or a seat: a second call
 * is a second journal, a second set of timers, a second read of the Junk folder and a second purchase.
 *
 * NO WIRE OF ITS OWN: over `"none"` the Junk folder is read by nobody and no suggestion is listed, priced or bought.
 * THE WIRE DECIDES WHAT IS ASKED, THE HOST WHAT IS DRAWN: where the host draws no shared control nothing binds the
 * run to the queue, so nothing is priced or bought there, with or without a press.
 */
import type { EngineMessage } from "@ohmail/wire";
import { useMemo } from "react";
import {
  autoUnsubscribeConfirms,
  mirrorSuggestionMarkOf,
  screeningDegrade,
  senderKey,
} from "@ohmail/client-engine";
import { useConsent } from "../consent/consent-row.js";
import { usePartition } from "../consent/partition.js";
import { useDemoMode, useDerivedVersion, useEngine, useResolvedDemoMode } from "../engine/index.js";
import { pileOrganizer } from "../lists/pile-note.js";
import { useMailState } from "../mail-state/mail-state-binding.js";
import { nothingOrganizesOf, screenerMode, type MailboxFacts } from "../mail-state/mail-state.js";
import { screeningShown, screeningVerdict } from "../press/press-verdict.js";
import { postureRefusal, rulesPostureOf } from "../press/rules-posture.js";
import { autoUnsubscribeDoor } from "../press/sender-screening.js";
import type { ShellDispatch } from "../press/shell-dispatch.js";
import { useStableCallback } from "../press/stable-callback.js";
import { usePresentedMirror } from "../reading/presented-mirror.js";
import type { Translator } from "../text/translator.js";
import type { DecisionDestination } from "./decision.js";
import { useJunkPileKey, useJunkWindow, type JunkWindowControl, type JunkWire } from "./junk-window.js";
import { useScreenerModel } from "./model.js";
import type { SuggestStanding } from "./no-suggestion.js";
import type { DecisionVerdict, ScreenerState, ScreenerText } from "./screener-state.js";
import {
  useScreenerSuggestions,
  type AutoOptInControl,
  type SuggestBatchControl,
  type SuggestWire,
  type ScreenerSuggestions,
} from "./screener-suggest.js";

export interface ScreenerLiveInput {
  /** The frame's one press seam: its undo door is the model's, and its window holds a rule change for its Undo. */
  readonly press: ShellDispatch;
  /** The host's scope, as the frame pinned it: whose journal and undo channel these are. */
  readonly scope: string;
  readonly mirrorAccount?: string;
  readonly text: ScreenerText;
  /** The catalogue's reader of the refusals every surface shares: the run says a refused purchase through it. */
  readonly aiRefusal: Translator;
  /** Where the frame stands: the Screener on screen, and its third section. Nothing is read for a place away. */
  readonly at: { readonly screener: boolean; readonly third: boolean };
  /** The host's own Junk wire, or `"none"`: over none the mail server's Junk folder is read by nobody. */
  readonly junkWire: JunkWire | "none";
  /** The host's own suggestion wire, or `"none"`: over none nothing is listed, priced or bought. */
  readonly suggestWire: SuggestWire | "none";
  /** Whether this host draws the shared suggestion control. Where it does not, nothing is priced or bought. */
  readonly suggestControl: boolean;
  readonly ownSuggest?: boolean;
  /**
   * Whether this host buys the batch nobody pressed for, where the account's own row says so. Where it does not,
   * the row is not read for it: a suggestion is bought on a press of the control and never otherwise.
   */
  readonly unpressed: boolean;
  readonly cloud?: boolean;
}

/** What a mounted frame holds of the Screener: its one model, and what runs beside it. */
export interface ScreenerLive {
  readonly model: ScreenerState;
  readonly windowDegrade: ReturnType<typeof screeningDegrade>;
  /**
   * The mail server's own Junk, read live; null where no window stands: the host named no wire, the account files
   * into no folders, or the invented mailbox is on screen.
   */
  readonly junk: JunkWindowControl | null;
  /** The suggestion run's control, bound to this render's queue; null where the host draws none or has no wire. */
  readonly suggest: SuggestBatchControl | null;
  /** The opt-in's quote, bound to this render's unsuggested senders; null over none or on the invented mailbox. */
  readonly autoOptIn: AutoOptInControl | null;
  readonly absorb: ScreenerSuggestions["absorb"];
  /** The refusal the run last met, standing until a later run contradicts it; null: none. */
  readonly standing: SuggestStanding | null;
  /** The senders the run is buying now, by sender key. */
  readonly inFlight: ReadonlySet<string>;
}

/**
 * Without a model on the server no press here can end in a suggestion, so none is offered. The server's own greeting
 * says it, or the first press, whose menu says it once.
 */
function offeredRun(
  run: Pick<ScreenerSuggestions, "standing">,
  withoutModel: boolean,
  control: SuggestBatchControl | null,
): Pick<ScreenerLive, "standing" | "suggest"> {
  const standing = withoutModel ? "no_model" : run.standing;
  return { standing, suggest: standing === "no_model" && control?.phase === "closed" ? null : control };
}

export function useScreenerLive({
  press,
  scope,
  mirrorAccount,
  text,
  aiRefusal,
  at,
  junkWire,
  suggestWire,
  suggestControl,
  ownSuggest = false,
  unpressed,
  cloud = false,
}: ScreenerLiveInput): ScreenerLive {
  const engine = useEngine();
  const version = useDerivedVersion();
  /* What is drawn reads the answer that is safe in render: the server's on the hydration render, so the markup
     matches the page that was served, and the browser's own from the render after it. */
  const demo = useDemoMode();
  /* What dials a wire is gated on the browser's own answer, never on the flag a page was served with. */
  const invented = useResolvedDemoMode();
  const consent = useConsent(); // throws where no ground stands above
  const { ownAddresses, firstImportDoneAt } = usePartition(); // throws where no ground stands above
  const presented = usePresentedMirror();
  if (presented === null)
    throw new Error("the Screener's model was mounted with no presented mirror above it");
  const { mailboxes: facts } = useMailState();
  /* Will a Screen out or Spam press also send the one-click unsubscribe: the account's switch, a service to reach,
     and a mailbox whose provider's word is read. The one answer every disclosure reads. */
  const { discloses } = autoUnsubscribeDoor({
    demo,
    known: consent.known,
    on: consent.autoUnsubscribe,
    standalone: consent.standalone,
    confirms: autoUnsubscribeConfirms(facts),
  });
  /* What this install may do with a decision, and the refusal a press would meet, from the mail state's roster. */
  const role = useMemo(
    () => ({ ...screenerMode(facts), pressRefusal: postureRefusal(rulesPostureOf(facts)) }),
    [facts],
  );
  const { shownAt, decisionVerdict } = useScreeningVerdict(
    engine,
    demo,
    invented,
    consent,
    role.mode,
    ownAddresses,
    firstImportDoneAt,
  );
  /* THE SUGGESTION RUN, once: what was bought is read when the Screener comes on screen, and a batch is bought
     without a press only for an account whose own row says so, on a host that buys such a batch. Over none it asks
     nothing. */
  const suggestText = useMemo(() => ({ screener: text.screener, aiRefusal }), [text.screener, aiRefusal]);
  const mirrorSuggestionOf = useStableCallback((address: string) =>
    mirrorSuggestionMarkOf(engine.read(), address),
  );
  const withoutModel = suggestWire !== "none" && suggestWire.noModel === true;
  const run = useScreenerSuggestions({
    active: !invented && at.screener,
    autoSuggest: unpressed && consent.autoSuggest && !withoutModel,
    permission: {
      known: consent.suggestionConsentKnown,
      version: consent.suggestionGrant,
      grant: consent.readSuggestionGrant,
      relayGrant: consent.relaySuggestionGrant,
    },
    toast: press.undoToast,
    text: suggestText,
    wire: suggestWire,
    mirrorSuggestionOf,
  });
  const model = useScreenerModel({
    engine,
    scope,
    mirrorAccount,
    version,
    toast: press.undoToast,
    text,
    /* Over no wire this host buys none and lists no decision another session left. */
    suggestions: suggestWire === "none" && !ownSuggest ? null : run.suggestions,
    presented,
    autoUnsubscribe: discloses,
    role,
    outstanding: run.outstandingDecisions,
    ownAddresses,
    shownAt,
    decisionVerdict,
    releaseWindow: press.screenerRelease ?? null,
    drawKeptFirst: at.screener,
    screenedBy: pileOrganizer(facts, cloud),
  });
  const junk = useJunkHere(
    press,
    junkWire,
    text.screener,
    { ...at, scope },
    !invented && consent.foldersEnabled,
    !demo && consent.foldersEnabled,
  );
  /* The control is bound at the render to the very lists the model computed in it, so the set that is priced and
     the set that is bought are one list. Bound only where the host draws it: the batch nobody presses for reads the
     list this binding leaves, so without a control it has nothing to buy. */
  const offered = !demo && suggestControl && suggestWire !== "none" && suggestWire.configured();
  const { standing, suggest } = offeredRun(run, withoutModel, offered ? suggestForSenders(run, model) : null);
  const windowDegrade = useMemo(
    () => (demo ? null : screeningNoticeOf(consent.screeningByMailbox, facts)),
    [demo, consent.screeningByMailbox, facts],
  );
  return {
    windowDegrade,
    standing,
    inFlight: run.inFlight,
    model,
    junk,
    suggest,
    absorb: run.absorb,
    autoOptIn: demo || suggestWire === "none" ? null : run.autoOptIn(model.unsuggestedSenders),
  };
}

function screeningNoticeOf(
  windows: Parameters<typeof screeningDegrade>[0],
  facts: readonly MailboxFacts[] | null,
): ReturnType<typeof screeningDegrade> {
  if (windows == null) return null;
  const unorganized = nothingOrganizesOf(facts);
  if (unorganized === null) return screeningDegrade(windows);
  // These mailboxes have no organizer to publish a window.
  const ids = new Set(unorganized.mailboxes.map(({ id }) => id));
  return screeningDegrade(Object.fromEntries(Object.entries(windows).filter(([id]) => !ids.has(id))));
}

/**
 * THE JUNK WINDOW, once: the folder's page and the preview are read when the frame comes up for an account that
 * files into folders (`on`), and again after a letter enters or leaves the spam pile. Over none it reads nothing,
 * says it is not supported, and no window stands. `on` is what dials, read off the browser's own answer; `drawn`
 * is whether the window is handed to be drawn, read off the answer that is safe in render.
 */
function useJunkHere(
  press: ShellDispatch,
  wire: JunkWire | "none",
  t: Translator,
  at: ScreenerLiveInput["at"] & Pick<ScreenerLiveInput, "scope">,
  on: boolean,
  drawn: boolean,
): JunkWindowControl | null {
  const moved = useJunkPileKey(on);
  const { scope } = at;
  const keep = useMemo(() => ({ on, moved, scope }), [on, moved, scope]);
  const junk = useJunkWindow(on && at.third, press.undoToast, wire, t, on && at.screener, keep);
  return drawn && junk.supported ? junk : null;
}

function useScreeningVerdict(
  engine: ReturnType<typeof useEngine>,
  demo: boolean,
  invented: boolean,
  consent: ReturnType<typeof useConsent>,
  mode: ReturnType<typeof screenerMode>["mode"],
  ownAddresses: ReturnType<typeof usePartition>["ownAddresses"],
  firstImportDoneAt: ReturnType<typeof usePartition>["firstImportDoneAt"],
) {
  /* The pressed rows the lists show at a place, read at the call over the lists' own partition. */
  const shownAt = useStableCallback((subject: readonly EngineMessage[], dest: DecisionDestination) =>
    screeningShown(engine.read(), subject, dest, {
      consent: demo ? null : consent,
      now: new Date(),
      ownAddresses,
      firstImportDoneAt,
    }),
  );
  const decisionVerdict: DecisionVerdict = useStableCallback((origin, decision, retro) => {
    if (engine !== origin) return null;
    if (invented || !consent.known || mode !== "organizer") return { key: "none" };
    return screeningVerdict(
      engine.verbRead(),
      decision.id,
      decision.from.address,
      decision.dest,
      decision.scope,
      {
        consent,
        now: new Date(),
        ownAddresses,
        firstImportDoneAt,
        retro,
      },
    );
  });
  return { shownAt, decisionVerdict };
}

function suggestForSenders(
  run: ReturnType<typeof useScreenerSuggestions>,
  model: ReturnType<typeof useScreenerModel>,
) {
  return run.forSenders(
    model.unsuggestedSenders,
    model.suggestedSenders,
    model.waitingCount - model.suggestedCount,
    model.queueSettled,
    {
      readQueue: model.waitingMore?.available === true,
      retry: model.waiting
        .filter((row) => row.ai?.noAnswer === "model_unavailable" || row.ai?.noAnswer === "model_declined")
        .map((row) => senderKey(row.from.address))
        .filter((sender) => model.unsuggestedSenders.includes(sender)),
    },
  );
}
