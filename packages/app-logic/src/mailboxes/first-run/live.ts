/**
 * THE FIRST RUN'S FACTS, LIVE: what the stage's model reads of the ground (`FirstRunGround`), assembled from the
 * ground's readers and the engine while the stage stands. The stage's seat calls it once a render; nothing of a shell
 * is read. Every reader here throws where the ground does not stand: a first run is never drawn over a guess.
 *
 * NOTHING IS DRAWN BEFORE BOTH ANSWERS: the rows are `null` until the account's mailboxes were read AND its consent
 * row answered by the live read. Both rest as "nothing has happened yet", and a setup drawn over a resting value would
 * stand over the mail of an account that finished it long ago. A boot cache is no answer: the device's cached row
 * carries neither the window's scope nor the stamp of setup, so a run drawn over it would offer, and store, a window
 * the person never chose.
 *
 * WHICH MAILBOX THE RUN IS ABOUT is the address's claim, answered by the account's own rows with the model's rule
 * (`subjectOf`). The one fact that is a hook's, the pull held for the store's answer about the Screener's queue, is
 * kept for that mailbox; a question about any other mailbox is refused, never answered with an empty record.
 */
import type { EngineMessage, FirstReadCounts } from "@ohmail/wire";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  consentPartition,
  firstContactTime,
  notifiedSenderName,
  type EntityReader,
  type OhmailEngine,
} from "@ohmail/client-engine";
import { useConsent } from "../../consent/consent-row.js";
import { usePartition, type Partition } from "../../consent/partition.js";
import { firstRunImportOver, useFirstRunQueueSettle } from "../../doors/first-run-queue-settle.js";
import { accountOrganizer, firstRunCounts, screenerForMailbox } from "../../doors/first-run-subject.js";
import { importOverOf } from "../../doors/onboarding.js";
import { useEngine } from "../../engine/context.js";
import type { PlaceLiveArgs } from "../../lists/place-live.js";
import { isSignInError, mailboxErrorKey } from "../../mail-state/mailbox-error-key.js";
import { FACTS_POLL_MS, useMailState, type MailStateBinding } from "../../mail-state/mail-state-binding.js";
import {
  hasMailboxFailure,
  liveMailboxes,
  serverUnreachable,
  type MailboxFacts,
} from "../../mail-state/mail-state.js";
import { shellConsentOptions, type ShellConsentFacts } from "../../press/consent-options.js";
import { usePresented } from "../../reading/presented-mirror.js";
import type { ScreenerState } from "../../screener/screener-state.js";
import { mailboxIdOfAnswer, subjectOf } from "../connect/subject.js";
import type { MailboxId } from "../connect/types.js";
import { markDecisionAsked } from "./decision-asked.js";
import type { FirstRunAbout, FirstRunGround, FirstRunPull, FirstRunRow, FirstRunSender } from "./ground.js";
import type { WindowChoice } from "./rules.js";

/** What only the stage's seat can read: the run's words off the address, the Screener's one model, its words, a date. */
export interface FirstRunLiveOwn {
  /** Which first run the address names: a first run, a re-run or an add. */
  readonly how: "run" | "again" | "add";
  /** The mailbox the address names, as it is written there: a claim until a row answers it. */
  readonly word: string | null;
  /** The frame's one Screener model: who waits, the count the rail draws, and the decision itself. */
  readonly screener: Pick<ScreenerState, "waiting" | "waitingCount" | "decide" | "role">;
  /** The Screener's own words for the card of the guided decision. */
  readonly words: {
    /** What stands beside a name that claims a company its address is not. */
    notBrand(brand: string): string;
    /** The caption of a sender's waiting letters: how many, and since when where a first contact stands apart. */
    held(count: number, firstContact: string | undefined): string;
  };
  /** An instant as a date in the reader's language and zone, or `null` where it names none. */
  dateOf(instant: string | null | undefined): string | null;
}

/** One row of the mail state as the run reads it. Absent and `null` are different answers: both are handed on. */
function rowOf(
  m: MailboxFacts,
  dateOf: FirstRunLiveOwn["dateOf"],
  stripOver: boolean | undefined,
): FirstRunRow | null {
  /* An id is minted in one place; a row whose id is none is no row of a run. */
  const id = mailboxIdOfAnswer(m.id);
  if (id === null) return null;
  const since = dateOf(m.organizedBy?.since);
  return {
    id,
    address: m.address,
    organizerRole: m.organizerRole,
    organizedBy: m.organizedBy,
    organizerState: m.organizerState,
    organizerEventAt: m.organizerEventAt,
    takeoverAuthorizedAt: m.takeoverAuthorizedAt,
    organizerChecked: m.organizerChecked,
    unreachable: serverUnreachable(m),
    failed: hasMailboxFailure(m),
    signInRefused: m.status === "error" && isSignInError(mailboxErrorKey(m.errorCode, m.errorDetail).key),
    organizeConsentedAt: m.organizeConsentedAt,
    initialImportCompletedAt: m.initialImportCompletedAt,
    importOver: stripOver,
    serverMessageCount: m.serverMessageCount,
    ...(since === null ? {} : { holderSince: since }),
  };
}

function useHistoryCount({
  engine,
  consent,
  partition,
  subject,
  held,
  readFirstRead,
}: {
  engine: OhmailEngine;
  consent: ShellConsentFacts;
  partition: Partition;
  subject: FirstRunRow | null;
  held: ReadonlySet<string>;
  readFirstRead: MailStateBinding["readFirstRead"];
}) {
  const { consentView, ownAddresses, firstImportDoneAt } = partition;
  return useCallback(
    async (window: WindowChoice): Promise<number | null> => {
      if (subject === null || !importOverOf(subject)) return null;
      const figures = await readFirstRead?.(subject.id, window);
      if (figures) return figures.history;
      if (consentView === null) return null;
      const coverage = engine.storeCoverage();
      const covered = coverage.state === "unread" ? await engine.readStoreCoverage() : coverage;
      if (covered.state !== "whole") return null;

      const now = new Date();
      const options = shellConsentOptions(consent, now, ownAddresses, firstImportDoneAt);
      const chosen = {
        // Agree stamps the account's first baseline and preserves it on later runs.
        baselineAt: consent.screeningBaselineAt ?? now.toISOString(),
        dormancyDays: window === "all" ? consent.dormancyDays : Number(window),
        scope: window === "all" ? ("all_time" as const) : ("window" as const),
      };
      // Preview the proposed window against the same rules as History without changing the live partition.
      const preview =
        options.byMailbox === undefined
          ? {
              ...options,
              baselineAt: chosen.baselineAt,
              dormancyDays: chosen.dormancyDays,
              screeningScope: chosen.scope,
            }
          : { ...options, byMailbox: { ...options.byMailbox, [subject.id]: chosen } };
      const { history } = consentPartition(engine.read(), preview);
      return history.filter((message) => message.mailboxId === subject.id && !held.has(message.id)).length;
    },
    [subject, consentView, consent, ownAddresses, firstImportDoneAt, engine, held, readFirstRead],
  );
}

function useStoredFirstRead(
  readFirstRead: MailStateBinding["readFirstRead"],
  scope: string,
  subjectId: MailboxId | null,
  windowKey: string,
  over: boolean | undefined,
): FirstReadCounts | null {
  const [stored, setStored] = useState<{
    subjectId: MailboxId;
    scope: string;
    windowKey: string;
    read: MailStateBinding["readFirstRead"];
    counts: FirstReadCounts;
  } | null>(null);
  useEffect(() => {
    if (subjectId === null || !readFirstRead) return;
    let current = true;
    let reading = false;
    const read = async () => {
      if (reading) return;
      reading = true;
      try {
        const counts = await readFirstRead(subjectId, "current");
        if (current && counts) setStored({ subjectId, scope, windowKey, read: readFirstRead, counts });
      } finally {
        reading = false;
      }
    };
    void read();
    const timer = over ? undefined : setInterval(() => void read(), FACTS_POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [readFirstRead, subjectId, scope, windowKey, over]);
  return stored?.subjectId === subjectId &&
    stored.scope === scope &&
    stored.windowKey === windowKey &&
    stored.read === readFirstRead
    ? stored.counts
    : null;
}

function usePullFigures({
  readFirstRead,
  scope,
  subject,
  consent,
  consentView,
  engine,
  presented,
  held,
  imported,
}: {
  readFirstRead: MailStateBinding["readFirstRead"];
  scope: string;
  subject: FirstRunRow | null;
  consent: ShellConsentFacts;
  consentView: Partition["consentView"];
  engine: OhmailEngine;
  presented: EntityReader;
  held: ReadonlySet<string>;
  imported: number | undefined;
}): { counts: Pick<FirstRunPull, "screened" | "history" | "comparable">; pulled: number; whole: boolean } {
  const subjectId = subject?.id ?? null;
  const mailboxWindow = subjectId === null ? undefined : consent.screeningByMailbox?.[subjectId];
  const mode = mailboxWindow?.scope ?? consent.screeningScope;
  const days = mailboxWindow?.dormancyDays ?? consent.dormancyDays;
  const baseline = mailboxWindow ? mailboxWindow.baselineAt : consent.screeningBaselineAt;
  const windowKey = JSON.stringify([mode, baseline, days]);
  const authoritative = useStoredFirstRead(readFirstRead, scope, subjectId, windowKey, subject?.importOver);
  const counts = useMemo(() => {
    if (authoritative) return authoritative;
    const history = (consentView?.history ?? []).filter((m) => !held.has(m.id));
    return firstRunCounts(presented.list<EngineMessage>("message"), history, subjectId);
  }, [authoritative, presented, consentView, held, subjectId]);
  const pulled = authoritative?.imported ?? imported ?? counts.screened + counts.history;
  const whole = authoritative !== null || engine.storeCoverage().state === "whole";
  const comparable = authoritative !== null || imported !== undefined;
  const figures = useMemo(
    () => ({ screened: counts.screened, history: counts.history, comparable }),
    [counts, comparable],
  );
  return { counts: figures, pulled, whole };
}

/** How many letters of a sender wait, and the newest of them: the Screener's row keeps them oldest first. */
function lettersOf(
  held: readonly { readonly subject: string; readonly snippet?: string }[],
): Pick<FirstRunSender, "held" | "letter"> {
  const newest = held.at(-1);
  const letter = newest && { subject: newest.subject, begins: newest.snippet ?? "" };
  return { held: held.length, ...(letter ? { letter } : {}) };
}

export function useFirstRunLive(args: PlaceLiveArgs, own: FirstRunLiveOwn): FirstRunGround {
  const engine = useEngine();
  const { mailboxes, refresh, importOver, readFirstRead } = useMailState(); // throws where no ground stands above
  const consent = useConsent(); // throws where no ground stands above
  const partition = usePartition(); // throws where no ground stands above
  const presented = usePresented(); // throws where no ground stands above
  const { how, word, screener, words, dateOf } = own;
  const held = args.press.deleting.held;
  const scope = args.scope;
  const facts = useMemo(() => liveMailboxes(mailboxes), [mailboxes]);
  const read = useMemo(
    () =>
      facts === null || !consent.known || !consent.onboardingKnown
        ? null
        : facts.flatMap((m) => rowOf(m, dateOf, importOver.get(m.id)) ?? []),
    [facts, consent.known, consent.onboardingKnown, importOver, dateOf],
  );
  const subject = subjectOf(read, word, how === "add" ? "add" : "run").mailbox;
  const subjectId: MailboxId | null = subject?.id ?? null;
  const rereadQueue = useCallback(() => engine.refreshScreenerWaiting(), [engine]);
  /* The pull waits for the store's answer about the Screener's queue once this mailbox's import ends. */
  const settling = useFirstRunQueueSettle({
    active: true,
    mailboxId: subjectId,
    over: subject !== null && importOverOf(subject),
    reread: rereadQueue,
  });
  const rows = useMemo(
    () =>
      read === null || !settling
        ? read
        : read.map((row) =>
            row.id === subjectId ? { ...row, importOver: firstRunImportOver(row.importOver, true) } : row,
          ),
    [read, settling, subjectId],
  );
  const many = (facts?.length ?? 0) > 1;
  /* The run's own queue: the senders whose letters wait in this mailbox, and only those a decision can be made of. */
  const queue = useMemo(
    () =>
      screenerForMailbox(
        screener.waiting.filter((row) => !("pinned" in row)),
        (id) => presented.get<EngineMessage>("message", id)?.mailboxId,
        subjectId,
        many,
      ),
    [screener.waiting, presented, subjectId, many],
  );
  const { counts, pulled, whole } = usePullFigures({
    readFirstRead,
    scope,
    subject,
    consent,
    consentView: partition.consentView,
    engine,
    presented,
    held,
    imported: facts?.find((m) => m.id === subjectId)?.messageCount,
  });
  const historyCount = useHistoryCount({ engine, consent, partition, subject, held, readFirstRead });
  const head = queue[0];
  const { waitingCount, decide, role } = screener;
  const queuedSenders = many ? queue.length : waitingCount;
  const sender = useMemo((): FirstRunSender | null => {
    if (head === undefined) return null;
    return {
      name: notifiedSenderName(head, words.notBrand),
      address: head.from.address,
      ...lettersOf(head.held),
      /* The rail's own count: the step and the rail never say two numbers. */
      waiting: waitingCount,
      since: words.held(head.held.length, firstContactTime(head)),
      /* The Screener's own decision, the one a press in the Screener makes a minute later. */
      decide: (to, opts) => decide(head, to, { read: opts.markRead, scope: opts.scope }),
    };
  }, [head, waitingCount, decide, words]);
  const about = useMemo(
    (): FirstRunAbout => ({
      screenerRole: role,
      queuedSenders,
      waitingSenders: waitingCount,
      pull: { ...counts, pulled, whole },
      historyCount,
      sender,
      queueSettling: settling,
      rereadQueue,
    }),
    [role, queuedSenders, waitingCount, counts, pulled, whole, historyCount, sender, settling, rereadQueue],
  );
  const account = useMemo(
    () => ({ onboardingCompletedAt: consent.onboardingCompletedAt }),
    [consent.onboardingCompletedAt],
  );
  /* What the account stored of the window, only where an answer is stored: the baseline is written by the consent
     itself and by the first decision, and rests null. A resting window is the product's default, never a choice. */
  const stored = consent.screeningBaselineAt !== null;
  const screening = useMemo(
    () => (stored ? { dormancyDays: consent.dormancyDays, scope: consent.screeningScope } : undefined),
    [stored, consent.dormancyDays, consent.screeningScope],
  );
  const organizer = useMemo(() => accountOrganizer(facts), [facts]);
  const drawn = useCallback(() => markDecisionAsked(scope), [scope]);

  return useMemo(
    (): FirstRunGround => ({
      rows,
      account,
      ...(screening === undefined ? {} : { screening }),
      accountOrganizer: organizer,
      about: (mailboxId) => {
        if (mailboxId !== subjectId)
          throw new Error("useFirstRunLive: asked about a mailbox the run is not about");
        return about;
      },
      refresh,
      drawn,
    }),
    [rows, account, screening, organizer, about, subjectId, refresh, drawn],
  );
}
