/**
 * WHO RUNS A VERB ON THE OPEN LETTER. Where the list that opened it handed its visit, every verb takes the list's own
 * path (`visit.act`): the list lands its cursor and answers Undo as it does for its own rows. Otherwise the reader's
 * own runners, through the one press seam. Reply and Forward open `write`'s reply where the shell handed one, before
 * anything else; otherwise they hand a draft to the place `write`. Nothing is sent from here.
 */
import { useTagsPreference } from "../../tags/preference.js";
import type { EntityReader } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { useContext, useMemo } from "react";
import { actionOriginOf } from "@ohmail/app-logic/action";
import { useMailboxFacts } from "@ohmail/app-logic/mail-state";
import {
  awaitsAnyReplyCopy,
  awaitsReplyCopy,
  isOwnVerb,
  mayMarkUnread,
  markSeenOver,
  moveTargetsOf,
  pileSubjectIds,
  readerZone,
  readIsItsRelease,
  resurfaceHorizonsIn,
  runOwnVerb,
  type VerbWords,
} from "@ohmail/app-logic/reader";
import {
  ListMeetingContext,
  ListMoveContext,
  usePresentedMirror,
  type ActionVisit,
  type ListVisit,
  type ThreadReadWiring,
} from "@ohmail/app-logic/reading";
import { stampFullDateTime, weekdayDateClock, zonedFields } from "@ohmail/app-logic/text/format";
import type { MessageAction, MoveTarget } from "@ohmail/app-logic/press/actions";
import {
  answeredBefore,
  mailboxAddressOf,
  replyAllRecipients,
  replyRecipients,
} from "@ohmail/app-logic/writing/compose-from";
import { useFrame } from "../../frame/commands.js";
import { useOwnAddresses, usePressWhereOn, useResurfaceTime } from "../../frame/room.js";
import type { LinkedDraft } from "../../host/index.js";
import { useLocale, useText, useTimeZone, type Locale } from "../../text/index.js";
import { useParts } from "../parts.js";
import type { ReaderReply } from "../ports.js";

type Answer = ReturnType<ReaderReply["useOpen"]>;
const noAnswer = (): Answer | null => null;
type Drafter = (messageId: string) => void;
const noDrafter = (): Drafter | null => null;

/** `write`'s open for an answer, or null where the shell handed none (the same hook on every render of an entry). */
export function useAnswer(): Answer | null {
  const { reply } = useParts();
  const useOpen: () => Answer | null = reply === "none" ? noAnswer : reply.useOpen;
  return useOpen();
}

const prefixed = (prefix: string, subject: string): string =>
  subject.toLowerCase().startsWith(prefix.toLowerCase()) ? subject : `${prefix} ${subject}`;

/** `write`'s Draft reply for a letter, or null where the shell's composition has no drafter (the same hook every render). */
export function useDrafter(): Drafter | null {
  const { reply } = useParts();
  const useDraft: () => Drafter | null = reply === "none" ? noDrafter : (reply.useDraft ?? noDrafter);
  return useDraft();
}

/**
 * The draft an answer starts from: the address it goes to and the subject it carries. Where a mirror is at hand it
 * reads as far as {@link hasReplyAll} does — the same `answeredBefore` value decides whom Reply all names, and the
 * mailbox the letter lies in stands in for the account's addresses while they have not answered.
 */
export function draftFor(
  action: "reply" | "reply_all" | "forward",
  m: EngineMessage,
  ownAddresses: readonly string[],
  mirror: EntityReader | null = null,
): LinkedDraft {
  if (action === "forward")
    return { to: [], cc: [], bcc: [], subject: prefixed("Fwd:", m.subject), body: "" };
  const mailboxAddress = mailboxAddressOf(mirror, m.mailboxId);
  const answered = mirror === null ? null : answeredBefore(mirror, m, ownAddresses, mailboxAddress);
  const all = action === "reply_all" ? replyAllRecipients(m, ownAddresses, answered, mailboxAddress) : null;
  const to = (all?.to ?? replyRecipients(m, ownAddresses, mailboxAddress) ?? [m.from]).map((p) => p.address);
  const cc = (all?.cc ?? []).map((p) => p.address);
  return { to, cc, bcc: [], subject: prefixed("Re:", m.subject), body: "" };
}

/** The time a letter comes back, as the line after the press says it: "Thu 3 Sep, 09:05". */
export function useWhenLabel(locale: Locale): (iso: string) => string {
  const zone = useTimeZone();
  return useMemo(() => {
    /* German sets its own points and commas: "Do., 3. Sept., 09:05". */
    const f =
      locale === "de"
        ? new Intl.DateTimeFormat(locale, {
            weekday: "short",
            day: "numeric",
            month: "short",
            hour: "2-digit",
            minute: "2-digit",
            timeZone: zone,
          })
        : null;
    return (iso: string) => {
      const at = new Date(iso);
      // A resurface that lands in a new year names that year, as the head's stamp does.
      if (zonedFields(at, zone).year !== zonedFields(new Date(), zone).year)
        return stampFullDateTime(at, zone, locale);
      return f === null ? weekdayDateClock(at, zone, locale) : f.format(at);
    };
  }, [locale, zone]);
}

/**
 * Reply all is a verb of its own where it reaches somebody Reply does not: the composer's own answer
 * (`replyAllRecipients`), so the verb and the letter's people are one decision. The account's own addresses are the
 * room's, the one set the send reads its audience with.
 */
export function hasReplyAll(
  message: EngineMessage | null,
  ownAddresses: readonly string[],
  mirror: EntityReader | null,
): boolean {
  if (message === null) return false;
  const mailboxAddress = mailboxAddressOf(mirror, message.mailboxId);
  const answered = mirror === null ? null : answeredBefore(mirror, message, ownAddresses, mailboxAddress);
  return replyAllRecipients(message, ownAddresses, answered, mailboxAddress) !== null;
}

export interface Verbs {
  /** Run `action` on the letter. */
  readonly act: (action: MessageAction, opener?: HTMLElement) => void;
  /** No list's visit and no press seam here: the reader's own verbs cannot run. */
  readonly idle: boolean;
  /** The Ohbox visit can release a resurfaced conversation through its existing Done action. */
  readonly done: boolean;
  readonly readSlot: "markRead" | "markUnread" | null;
  /** A resurfaced letter keeps Done on the bar and its own read state in More. */
  readonly readInMenu: boolean;
  /**
   * How many letters the read slot's press marks read: the list's read set of the open conversation (0 where no list's
   * visit stands, where the press marks the open letter alone). The slot says the count where it is more than one.
   */
  readonly readCount: number;
  /** Put a tag on the letter or take it off. */
  readonly tag: ((tagId: string, name: string, on: boolean) => void) | null;
  /** Create a tag with the assignment when the letter's mailbox permits it. */
  readonly createTag: ((name: string) => void) | null;
  /** The letter's tags, by id. */
  readonly tagged: readonly string[];
  /**
   * The places the letter may be moved to. A move writes the sender's routing through the list's visit or Move handler.
   */
  readonly moves: readonly MoveTarget[];
  /** The letter a Move takes, where a Move is offered: a folder of its mailbox may take it too. */
  readonly moving: string | null;
  /** More than one person besides the sender has the letter: Reply all is a verb of its own. */
  readonly replyAll: boolean;
  /** Draft reply on the letter, behind More; null where no drafter stands. */
  readonly draft: (() => void) | null;
  /**
   * The pile the letter is filed in, of the three the panel's Later, Park and Resurface put it in and take it out of;
   * null in none (a letter brought back to the top is in none of them).
   */
  readonly filed: "reply_later" | "set_aside" | "bubbled_up" | null;
  readonly pendingReplyCopy: boolean;
  /** Where Action opened the letter: its own verbs, which take the read slot's place (Done) and follow it. */
  readonly action: ActionVisit | null;
}

export function useVerbs(
  message: EngineMessage | null,
  visit: ListVisit | null,
  own: Pick<ThreadReadWiring, "onMarkUnread"> | null,
  latest?: EngineMessage,
  filingMembers: readonly EngineMessage[] = [],
  moveFrom?: EngineMessage,
): Verbs {
  /* List verbs use the list's own path. The press seam also serves readers that have no list visit. */
  const press = usePressWhereOn();
  const listMove = useContext(ListMoveContext);
  const move = listMove && (moveFrom !== undefined || visit === null) ? listMove : null;
  const moveTarget = move ? (moveFrom ?? message) : message;
  const returnToOrigin = visit?.action?.returnToOrigin;
  const origin = returnToOrigin && moveTarget !== null ? actionOriginOf(moveTarget) : null;
  const afterAction = useContext(ListMeetingContext)?.afterAction;
  const { commands, host, route } = useFrame();
  const answer = useAnswer();
  const ownAddresses = useOwnAddresses();
  const drafter = useDrafter();
  /* The account's resurface hour, as the shell handed it to the room: what the quick return books at. */
  const hour = useResurfaceTime();
  const t = useText("reader");
  const locale = useLocale();
  const words: VerbWords = useMemo(
    () => ({
      queued: t("toast.queued"),
      aside: t("toast.aside"),
      unqueued: t("toast.unqueued"),
      unparked: t("toast.unparked"),
      resurfaces: (when) => t("toast.resurfaces", { when }),
      resurfaceNow: t("toast.resurfaceNow"),
    }),
    [t],
  );
  const whenLabel = useWhenLabel(locale);
  const releases = visit !== null && message !== null && readIsItsRelease(message);
  const readSlot = readSlotOf(message, visit, releases);
  const replyTo = latest ?? message;
  const pendingReplyCopy = usePendingReplyCopy(message?.id, filingMembers, visit !== null);
  const act = (asked: MessageAction, opener?: HTMLElement): void => {
    if (message === null) return;
    if (pendingReplyCopy && (asked === "later" || asked === "aside")) return;
    let action = asked;
    if (action === "reply" || action === "reply_all" || action === "forward") {
      const target = (action === "forward" ? message : replyTo) ?? message;
      if (answer !== null) {
        answer(target.id, action, undefined, opener);
        return;
      }
      if (visit === null || target.id !== message.id) {
        commands.write(draftFor(action, target, ownAddresses, host.engine.read()));
        return;
      }
    }
    if (origin !== null && action === `move:${origin}`) {
      returnToOrigin?.();
      return;
    }
    if (move && moveTarget && action.startsWith("move:")) {
      afterAction?.(moveTarget);
      move(moveTarget, action.slice("move:".length) as MoveTarget);
      return;
    }
    if (action === "unread" && releases && visit !== null) {
      if (!message.unread) visit.wiring.onMarkUnread(message.id);
      else if (press) void markSeenOver(press)([message.id], false, undefined, message.id);
      return;
    }
    if (visit !== null) {
      visit.act(action);
      return;
    }
    /* The quick return (`b` on a letter with no booking), where no list's visit runs it: tomorrow at the account's
       hour, minted at the press, as the chooser's own Tomorrow is. */
    if (action === "resurface")
      action = `resurface:${resurfaceHorizonsIn(new Date(), hour.stored, readerZone()).tomorrow.iso}`;
    if (!isOwnVerb(action) || press === null) return;
    if (action === "delete" && host.engine.verbRead().get<EngineMessage>("message", message.id) == null)
      return;
    if (action === "unread" && !message.unread) {
      if (own) own.onMarkUnread(message.id);
      else void markSeenOver(press)([message.id], true);
      return;
    }
    const acted = runOwnVerb(press, words, action, message, whenLabel);
    if (acted && !afterAction?.(message) && action === "delete") commands.open(null);
  };
  const tagVerbs = useTagVerbs(message, press);
  const moves =
    (visit !== null || move !== null) && moveTarget !== null ? moveTargetsOf(moveTarget, origin) : [];
  const replyAll = hasReplyAll(replyTo, ownAddresses, host.engine.read());
  const pile = message?.triage?.state;
  const filed = pile === "reply_later" || pile === "set_aside" || pile === "bubbled_up" ? pile : null;
  return {
    act,
    done: releases && route.place === "ohbox",
    readSlot,
    readInMenu: releases,
    readCount: releases ? 0 : (visit?.readSet.length ?? 0),
    idle: visit === null && press === null,
    ...tagVerbs,
    moves,
    moving: moves.length > 0 ? (moveTarget?.id ?? null) : null,
    replyAll,
    draft: drafter !== null && replyTo !== null ? () => drafter(replyTo.id) : null,
    filed,
    pendingReplyCopy,
    action: visit?.action ?? null,
  };
}

function readSlotOf(
  message: EngineMessage | null,
  visit: ListVisit | null,
  releases: boolean,
): Verbs["readSlot"] {
  if (message === null) return null;
  /* No list visit and a read letter of the account's own (a Sent copy): marking it unread is no offer. */
  if (visit === null && !message.unread && !mayMarkUnread(message)) return null;
  const hasUnread = visit !== null && !releases ? visit.readSet.length > 0 : message.unread;
  return hasUnread ? "markRead" : "markUnread";
}

function usePendingReplyCopy(
  id: string | undefined,
  members: readonly EngineMessage[],
  fromList: boolean,
): boolean {
  const { host, route } = useFrame();
  const presented = usePresentedMirror();
  const waiting = (messageId: string | undefined) => awaitsReplyCopy(host.engine.store, messageId);
  /* Nothing waits on most opens: the pile is walked only while a sent reply's copy is still on its way. */
  if (!awaitsAnyReplyCopy(host.engine.store)) return false;
  return (
    waiting(id) ||
    members.some((member) => waiting(member.id)) ||
    (fromList &&
      presented !== null &&
      id !== undefined &&
      pileSubjectIds(presented, id, host.engine.openRowHeld(), route.place === "ohbox").some(waiting))
  );
}

function useTagVerbs(
  message: EngineMessage | null,
  press: ReturnType<typeof usePressWhereOn>,
): Pick<Verbs, "tag" | "createTag" | "tagged"> {
  const t = useText("tag");
  const mailboxes = useMailboxFacts();
  const tagged = message?.labels ?? [];
  const { enabled } = useTagsPreference();
  if (!enabled || message === null || press === null) return { tag: null, createTag: null, tagged };

  const tag = (tagId: string, name: string, assigned: boolean, createName?: string) =>
    press.mutateAndReportConfirmed(
      {
        kind: "tag_assign",
        messageId: message.id,
        tagId,
        assigned,
        ...(createName === undefined ? {} : { createName }),
      },
      t(assigned ? "toastTagged" : "toastUntagged", { name }),
    );
  const readsOnly = mailboxes?.find(({ id }) => id === message.mailboxId)?.organizerRole === "reader";
  return {
    tag,
    createTag: readsOnly ? null : (name) => tag(crypto.randomUUID(), name, true, name),
    tagged,
  };
}
