/**
 * THE FIRST RUN, AS ONE MODEL: which mailbox the run is about (the route's word is a claim; the account's own row
 * answers it), the facts the derivation reads, the cursor, the writes, the one parked press and each step's own hook.
 * The stage draws from this and holds nothing of its own. Its inputs are an input record: the host's verbs, the
 * door's word, the ground's facts and the route's words; nothing is read from the old shell.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { askForReports, type OnboardingDoor, type OnboardingFacts } from "../../doors/onboarding.js";
import type { FirstRunSubjectState } from "../../doors/first-run-subject.js";
import { subjectOf } from "../connect/subject.js";
import type { MailboxId } from "../connect/types.js";
import { screenerPressRefused } from "../../press/rules-posture.js";
import { useStageActions, type StageActions } from "./actions.js";
import { agreedHere } from "./decision-asked.js";
import type { FirstRunAbout, FirstRunGround, FirstRunRow, FirstRunVerbs } from "./ground.js";
import { undecided } from "./rules.js";
import { useAgree, type Agree } from "./use-agree.js";
import { useCursor, type Cursor } from "./use-cursor.js";
import { useDecide, type Decide } from "./use-decide.js";
import { useGated, type Gated, type GatedAct } from "./use-gated.js";
import { useHolderWait, type HolderWait } from "./use-holder-wait.js";
import { usePull, type Pull } from "./use-pull.js";
import { useStageFacts } from "./use-stage-facts.js";
import { useWrites, type Writes } from "./use-writes.js";

export interface FirstRunInput {
  readonly verbs: FirstRunVerbs;
  /** Which first run this shell walks: the host's own word. */
  readonly door: OnboardingDoor;
  readonly ground: FirstRunGround;
  /** The route's words: a first run, a re-run (`again`) or an add (`add`), and the mailbox it names. */
  readonly how: "run" | "again" | "add";
  readonly word: string | null;
  readonly list: boolean;
  readonly scope: string | null;
  readonly returnToChooser?: () => void;
  /** A dialog for the second factor stands here. */
  readonly factor: boolean;
  /** Leave the stage; the route goes back to the app. */
  leave(): void;
  /** Point the run at a mailbox: `replace` for the row an add just made, `push` for one the person chose. */
  name(mailboxId: MailboxId, how: "replace" | "push"): void;
  /** Open the add-mailbox run while keeping this setup's connected list available on return. */
  addMailbox(): void;
}

export interface FirstRun {
  readonly rows: readonly FirstRunRow[] | null;
  readonly subject: FirstRunSubjectState;
  /** The row this run is about. */
  readonly mailbox: FirstRunRow | null;
  /** The first setup agreement covers every connected mailbox in one sitting. */
  readonly bulk: boolean;
  /** The mailboxes the shared agreement names and sends to. */
  readonly agreementMailboxIds: readonly MailboxId[];
  readonly about: FirstRunAbout;
  readonly facts: OnboardingFacts;
  readonly importReallyOver: boolean;
  readonly sweepHolding: boolean;
  readonly cursor: Cursor;
  readonly writes: Writes;
  readonly gated: Gated;
  readonly agree: Agree;
  readonly wait: HolderWait;
  readonly pull: Pull;
  readonly decide: Decide;
  readonly acts: StageActions;
  readonly askReports?: (asked?: boolean) => boolean;
  readonly rerun: boolean;
  readonly add: boolean;
  readonly list: boolean;
  /** Which destructive verb asks in the foot, if one does. */
  readonly confirm: "cancel" | "restart" | null;
  setConfirm(next: "cancel" | "restart" | null): void;
  /** The sentence on screen is a refused Forget's: Start over's confirm carries it, not the step. */
  readonly forgetRefused: boolean;
  /** A first mailbox on a door whose connect is a page of its own: the step hands off to it. */
  readonly handOff: boolean;
  /**
   * An add whose address names a mailbox the account's rows do not hold yet: its create answered and the facts lag.
   * The word is a claim no row answers, so the step says to wait and draws no form and no verb of a mailbox.
   */
  readonly lagging: boolean;
  /** Who organizes this account's mail, for the connect step's note before a reader is connected. */
  readonly accountOrganizer: FirstRunGround["accountOrganizer"];
  /** A self-hosted server's operator set a model: the AI answer's step says so. */
  readonly operatorModel: boolean;
}

const NO_ROWS: readonly FirstRunRow[] = [];

/**
 * THE MAILBOXES ONE AGREE OF THE FIRST SETUP NAMES AND SENDS TO: the run's own and every other one nobody decided about
 * (`undecided`), where there are two or more. Never one this launch has just agreed about, whose row may still read
 * undecided for a moment. A mailbox whose claim question this run answered keeps its own screen: a takeover is for the
 * mailbox chosen by name.
 */
function initialSetupMailboxes(
  first: boolean,
  mailboxId: MailboxId | null,
  rows: readonly FirstRunRow[] | null,
  claimAnswered: boolean,
): { bulk: boolean; ids: readonly MailboxId[] } {
  const open = first && rows !== null ? rows.filter((row) => undecided(row) && !agreedHere(row.id)) : [];
  const ids = open.map((row) => row.id);
  const bulk = !claimAnswered && mailboxId !== null && ids.includes(mailboxId) && ids.length >= 2;
  return { bulk, ids: bulk ? ids : [] };
}

function useInitialSetupMailboxes(
  input: FirstRunInput,
  mailboxId: MailboxId | null,
  claimAnswered: boolean,
): { bulk: boolean; ids: readonly MailboxId[] } {
  const first = input.how === "run" && !input.ground.account.onboardingCompletedAt;
  const rows = input.ground.rows;
  return useMemo(
    () => initialSetupMailboxes(first, mailboxId, rows, claimAnswered),
    [first, mailboxId, rows, claimAnswered],
  );
}

/** One function for the life of the mount that always calls the newest one handed. */
function useStable<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const ref = useRef(fn);
  ref.current = fn;
  const [stable] = useState(
    () =>
      (...args: A) =>
        ref.current(...args),
  );
  return stable;
}

/**
 * WHATEVER CHANGES WHAT THE PARKED PRESS WOULD SEND empties the slot and closes the dialog: the step, the mailbox, the
 * window, the claim question's answer; a refused Forget's prompt lives only with Start over's confirm. And NOTHING TO
 * DRAW HANDS THE ROUTE BACK, while only a drawn step counts as the launch's organize ask.
 */
function useStageEffects(e: {
  readonly gated: Gated;
  readonly step: string | null;
  readonly mailboxId: MailboxId | null;
  readonly win: string;
  readonly choice: string | null;
  readonly confirm: "cancel" | "restart" | null;
  readonly open: boolean;
  leave(): void;
  drawn(): void;
}): void {
  const { withdraw, state } = e.gated;
  const { step, mailboxId, win, choice, confirm, open, leave, drawn } = e;
  useEffect(() => {
    withdraw();
  }, [withdraw, step, mailboxId, win, choice]);
  const parkedForget = state.at === "asking" && state.act.verb === "forget";
  useEffect(() => {
    if (confirm !== "restart" && parkedForget) withdraw("forget");
  }, [confirm, parkedForget, withdraw]);
  useEffect(() => {
    if (!open) return;
    if (step === null) leave();
    else drawn();
  }, [open, step, leave, drawn]);
}

function useFirstRunEffects(
  input: FirstRunInput,
  e: Omit<Parameters<typeof useStageEffects>[0], "leave" | "drawn">,
): void {
  useStageEffects({ ...e, leave: useStable(input.leave), drawn: useStable(input.ground.drawn) });
}

export function useFirstRun(input: FirstRunInput): FirstRun {
  const { verbs, door, ground, how } = input;
  const add = how === "add";
  const rerun = how === "again";
  const rows = ground.rows,
    found = subjectOf(rows, input.word, add ? "add" : "run");
  const mailbox = found.mailbox;
  const mailboxId = mailbox?.id ?? null;
  const about = ground.about(mailboxId);
  const read: OnboardingFacts = useMemo(
    () => ({ door, mailbox, account: ground.account, ai: verbs.ai, queuedSenders: about.queuedSenders }),
    [door, mailbox, ground.account, verbs.ai, about.queuedSenders],
  );
  /* The ground hands fresh closures; the timers and the writes read the newest. */
  const refresh = useStable(ground.refresh);
  const rereadQueue = useStable(about.rereadQueue);
  const stage = useStageFacts({ read, mailboxId, rereadQueue });
  const facts = stage.facts;
  const cursor = useCursor({
    facts,
    mailboxId,
    rerun,
    add,
    vanished: found.state === "vanished",
    fromChooser: input.returnToChooser !== undefined,
    choose: found.state === "choose" && (rows ?? NO_ROWS).length > 1,
  });
  const { bulk, ids: mailboxIds } = useInitialSetupMailboxes(input, mailboxId, cursor.claimAnswered);
  const writes = useWrites({ step: cursor.step, rerun, setAt: cursor.setAt, refresh, factor: input.factor });
  const [confirm, setConfirm] = useState<"cancel" | "restart" | null>(null);
  const [forgetRefused, setForgetRefused] = useState(false);
  const wait = useHolderWait({
    decisionBlocked: about.screenerRole !== undefined && screenerPressRefused(about.screenerRole),
    facts,
    step: cursor.step,
    mailboxId,
    claimAnswered: cursor.claimAnswered,
    refresh,
  });
  const agree = useAgree({
    verbs,
    facts,
    read,
    step: wait.awaiting ? null : cursor.step,
    scope: input.scope,
    how,
    mailboxId,
    bulk,
    mailboxIds,
    claimAnswered: cursor.claimAnswered,
    rerun,
    ...(ground.screening ? { screening: ground.screening } : {}),
  });
  const pull = usePull({
    pulled: about.pull.pulled,
    mailboxId,
    serverMessageCount: about.pull.comparable === false ? undefined : mailbox?.serverMessageCount,
    unreachable: read.mailbox?.unreachable === true,
    importOver: stage.importReallyOver,
  });
  const { sender } = about;
  const decide = useDecide({ verbs, step: cursor.step, mailboxId, sender, takeover: agree.takeover });
  const sendRef = useRef<StageActions["send"] | null>(null);
  const gated = useGated<GatedAct>((run) => sendRef.current!(run));
  const acts = useStageActions({
    input,
    mailboxId,
    facts,
    stage,
    cursor,
    writes,
    gated,
    agree,
    wait,
    decide,
    setConfirm,
    setForgetRefused,
  });
  sendRef.current = acts.send;
  useFirstRunEffects(input, {
    gated,
    step: cursor.step,
    mailboxId,
    win: agree.win,
    choice: agree.choice,
    confirm,
    open: rows !== null,
  });

  return {
    rows,
    subject: found.state,
    askReports: (asked) => askForReports(input.how, facts.account.onboardingCompletedAt, asked),
    mailbox,
    bulk,
    agreementMailboxIds: mailboxIds,
    about,
    facts,
    importReallyOver: stage.importReallyOver,
    sweepHolding: stage.sweepHolding,
    cursor,
    writes,
    gated,
    agree,
    wait,
    pull,
    decide,
    acts,
    rerun,
    add,
    list: input.list,
    confirm,
    setConfirm,
    forgetRefused,
    handOff: verbs.setupHref !== undefined && verbs.resume !== undefined && !add && facts.mailbox === null,
    lagging: found.state === "pending" && input.word !== null,
    accountOrganizer: ground.accountOrganizer,
    operatorModel: verbs.selfhostAi === true,
  };
}
