/**
 * AGREE, AND THE CLAIM QUESTION BEFORE IT. The consent, the window and the scope ride ONE call
 * (`POST /mailboxes/:id/organize`), so the window step builds that one press; the claim question ("Organize here
 * instead" or "Just read it here") decides only whether it asks for a takeover. The window is pre-filled from what the
 * account stored and 365 days on a first run, unless the current tab has a pending choice; what agreeing will screen is read before the press for the window being
 * chosen, and read again while the first import still reads mail.
 */
import { useEffect, useMemo, useState } from "react";
import type { FirstRunDecisionCount } from "../../doors/first-run-host.js";
import type { OnboardingFacts, OnboardingStep } from "../../doors/onboarding.js";
import { holderStopped, takeoverState, type TakeoverState } from "../../reading/reader-holder.js";
import { durableSessionGet, durableSessionRemove, durableSessionSet } from "../../storage/durable.js";
import type { MailboxId } from "../connect/types.js";
import { decisionCountOf } from "./answers.js";
import type { FirstRunVerbs, Screening } from "./ground.js";
import { initialWindow, raiseStamp, WINDOWS, type WindowChoice } from "./rules.js";
import type { GatedAct } from "./use-gated.js";

/** How often the window's count is read again while the first import reads mail: at least this, and ten reads' time. */
export const COUNT_REREAD_MS = 5_000;

export interface AgreeInput {
  readonly verbs: FirstRunVerbs;
  readonly facts: OnboardingFacts;
  /** The facts as read, before the stage's own assertions: the takeover's stamps are the row's. */
  readonly read: OnboardingFacts;
  readonly step: OnboardingStep | null;
  readonly mailboxId: MailboxId | null;
  readonly scope: string | null;
  readonly how: "run" | "again" | "add";
  /** Initial setup can authorize every connected mailbox from one screen. */
  readonly bulk: boolean;
  readonly mailboxIds: readonly MailboxId[];
  readonly claimAnswered: boolean;
  readonly rerun: boolean;
  readonly screening?: { readonly dormancyDays: number; readonly scope: "window" | "all_time" };
}

export interface Agree {
  readonly win: WindowChoice;
  setWin(next: WindowChoice): void;
  clearWindow(reset?: boolean): void;
  /** The claim question's answer: the person's press, else "here" over a stopped holder or a consented mailbox. */
  readonly choice: "here" | "read" | null;
  choose(next: "here" | "read"): void;
  /** The holder stopped checking in: every sentence of the question takes its stopped twin. */
  readonly stopped: boolean;
  /** A claim was authorized in this run: "on its next pass", never a success. */
  readonly claimed: boolean;
  /** What agreeing will screen, for this mailbox and this window, or `null`. */
  readonly count: FirstRunDecisionCount | null;
  /** The count read for each mailbox named by the shared agreement. */
  readonly mailboxCounts: ReadonlyMap<MailboxId, FirstRunDecisionCount | null>;
  /** The count of this window is asked for and not read yet. */
  readonly counting: boolean;
  /** Whether every target has a count answer, where the door offers counts. */
  readonly countsReady: boolean;
  /** The takeover this run asked for, read off the row. */
  readonly takeover: TakeoverState | null;
  /** Agree, as the value the press sends. */
  agreeAct(): GatedAct | null;
  /** "Organize here instead" on a consented mailbox, as the value the press sends. */
  takeoverAct(): GatedAct | null;
  /** What a stored Agree or a taken claim leaves behind. */
  asked(mailboxId: MailboxId): void;
  claimedHere(): void;
}

function screeningOf(win: WindowChoice): Screening {
  return win === "all" ? { scope: "all_time" } : { dormancyDays: Number(win), scope: "window" };
}

/** What agreeing will screen, for the window being chosen; read again while the first import still reads mail. */
function useDecisionCounts(
  input: AgreeInput,
  win: WindowChoice,
  takingOver: boolean,
): { values: ReadonlyMap<MailboxId, FirstRunDecisionCount | null>; ready: boolean } {
  const { verbs, step, mailboxId, bulk, mailboxIds } = input;
  const ids = useMemo(
    () => (bulk ? mailboxIds : mailboxId === null ? [] : [mailboxId]),
    [bulk, mailboxId, mailboxIds],
  );
  const key = `${ids.join(",")}|${win}`;
  const [read, setRead] = useState<{
    key: string;
    values: ReadonlyMap<MailboxId, FirstRunDecisionCount | null>;
  } | null>(null);
  useEffect(() => {
    const count = verbs.countDecision;
    if ((step !== "consent" && step !== "window") || ids.length === 0 || takingOver || !count) return;
    let live = true;
    let again: ReturnType<typeof setTimeout> | null = null;
    const ask = (): void => {
      const started = Date.now();
      Promise.all(
        ids.map((id) =>
          count.call(verbs, id, screeningOf(win)).then(
            (answer) => decisionCountOf(answer),
            () => null,
          ),
        ),
      ).then((answers) => {
        if (!live) return;
        const values = new Map<MailboxId, FirstRunDecisionCount | null>();
        answers.forEach((value, index) => values.set(ids[index]!, value));
        setRead({ key, values });
        if (answers.some((value) => value !== null && !value.mirrored))
          again = setTimeout(ask, Math.max(COUNT_REREAD_MS, 10 * (Date.now() - started)));
      });
    };
    ask();
    return () => {
      live = false;
      if (again !== null) clearTimeout(again);
    };
  }, [ids, key, step, takingOver, verbs, win]);
  const values = read !== null && read.key === key && !takingOver ? read.values : new Map();
  return { values, ready: !verbs.countDecision || (read !== null && read.key === key) };
}

const WINDOW_DRAFT_KEY = "ohmail.setup.windowDraft";

function readDraft(scope: string | null): string | null {
  if (scope === null) return null;
  const saved = durableSessionGet(WINDOW_DRAFT_KEY);
  if (saved === null) return null;
  try {
    const value: unknown = JSON.parse(saved);
    const identity: unknown = Array.isArray(value) ? value[0] : null;
    return Array.isArray(identity) && identity[0] === scope ? saved : null;
  } catch {
    return null;
  }
}

export function useAgree(input: AgreeInput): Agree {
  const { facts, read, mailboxId, claimAnswered, rerun, bulk, mailboxIds } = input;
  const identity = [input.scope, input.how, mailboxId, facts.account.onboardingCompletedAt];
  const draftValue = (choice: WindowChoice): string => JSON.stringify([identity, choice]);
  const [win, setWin] = useState<WindowChoice>(() => {
    const saved = readDraft(input.scope);
    return WINDOWS.find((choice) => saved === draftValue(choice)) ?? initialWindow(input.screening);
  });
  const [picked, setPicked] = useState<"here" | "read" | null>(null);
  const [claimed, setClaimed] = useState(false);
  const [ask, setAsk] = useState<{ mailboxId: MailboxId; floor: string | null } | null>(null);
  const stopped = holderStopped(facts.mailbox);
  /* NOTHING IS PRE-SELECTED OVER A LIVE HOLDER: an unread Continue displaced a running organizer. */
  const choice = picked ?? (stopped || facts.mailbox?.organizeConsentedAt ? "here" : null);
  const takingOver = claimAnswered && choice === "here";
  const counts = useDecisionCounts(input, win, takingOver);
  const count = mailboxId === null ? null : (counts.values.get(mailboxId) ?? null);
  const multi = bulk && mailboxIds.length >= 2 && !takingOver;

  const seen = read.mailbox?.takeoverAuthorizedAt ?? null;
  useEffect(() => {
    if (seen === null) return;
    setAsk((a) => {
      if (a === null || a.mailboxId !== mailboxId) return a;
      const floor = raiseStamp(a.floor, seen);
      return floor === a.floor ? a : { ...a, floor };
    });
  }, [seen, mailboxId]);
  const takeover = takeoverState(
    facts.mailbox,
    ask !== null && ask.mailboxId === mailboxId
      ? { floor: ask.floor ?? read.mailbox?.organizeConsentedAt ?? null }
      : null,
  );

  return {
    win,
    setWin: (next) => {
      setWin(next);
      if (input.scope !== null && mailboxId !== null) {
        durableSessionSet(WINDOW_DRAFT_KEY, draftValue(next), "ui.flag");
      }
    },
    clearWindow: (reset) => {
      const saved = readDraft(input.scope);
      if (saved !== null && (mailboxId === null || WINDOWS.some((choice) => saved === draftValue(choice)))) {
        durableSessionRemove(WINDOW_DRAFT_KEY, "ui.flag");
      }
      if (reset) setWin(initialWindow(input.screening));
    },
    choice,
    choose: setPicked,
    stopped,
    claimed,
    count,
    mailboxCounts: counts.values,
    counting: !counts.ready && !takingOver,
    countsReady: !multi || counts.ready,
    takeover,
    agreeAct: () => {
      if (mailboxId === null) return null;
      /* A TAKEOVER ONLY BY NAME: the person chose "Organize here instead" in this run; every other Agree is a join. */
      const intent = takingOver ? "takeover" : "join";
      return {
        verb: "agree",
        mailboxId,
        body: {
          screening: screeningOf(win),
          ...(intent === "join" && count !== null ? { screenBacklog: true as const } : {}),
          intent,
        },
        ...(multi
          ? {
              mailboxIds,
              mailboxBodies: mailboxIds.map((id) => ({
                mailboxId: id,
                body: {
                  screening: screeningOf(win),
                  ...(counts.values.get(id) !== null && counts.values.has(id)
                    ? { screenBacklog: true as const }
                    : {}),
                  intent: "join" as const,
                },
              })),
            }
          : {}),
        sweeps: intent === "join" && !rerun && count !== null && count.senders > 0,
        reader: facts.mailbox?.organizerRole === "reader",
      };
    },
    takeoverAct: () => (mailboxId === null ? null : { verb: "takeover", mailboxId }),
    asked: (id) => setAsk({ mailboxId: id, floor: null }),
    claimedHere: () => setClaimed(true),
  };
}
