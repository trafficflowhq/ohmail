/**
 * WHAT A LIST HANDS THE READING COLUMN. The letter it opened comes with the list's own visit of it (the read rule's
 * record and the hold's doors, the read set, the open row's verbs and the two steps), and with nothing open the
 * list says what it holds. One object for any list, so the column never reads a list's own model.
 */
import { createContext, useContext, type Context } from "react";
import { senderKey } from "@ohmail/client-engine";
import type { EngineMessage, MessageBody } from "@ohmail/wire";
import type { MessageAction, MoveTarget } from "../press/actions.js";
import type { ThreadReadWiring } from "./reader-seen.js";

export interface ListStep {
  readonly disabled: boolean;
  readonly run: () => void;
  readonly label: string;
}

/** What a list hands the reading column for the letter it opened. */
export interface ListVisit {
  /** The letter this visit is of. */
  readonly openId: string;
  /** A row already answered by this place, when the reader needs to verify it off the mirror. */
  readonly row?: EngineMessage;
  /** As its row presents it: a letter that came back reads unread whatever its stored flag says. */
  readonly unread: boolean;
  /** The read rule's record, the hold's doors, the walk channel. */
  readonly wiring: ThreadReadWiring;
  /** What the read slot marks; empty, the slot offers Mark unread. */
  readonly readSet: readonly string[];
  /** A verb on the open letter, through the list's own path. */
  readonly act: (action: MessageAction) => void;
  readonly step: { readonly up: ListStep; readonly down: ListStep };
  /** ACTION: the open letter stands in Action, and these are its own verbs (`../action`). */
  readonly action?: ActionVisit;
}

/** What a letter open in Action carries to the reading column: its line, and its three verbs. */
export interface ActionVisit {
  /** What to do, and by when (a day, `YYYY-MM-DD`): the line over the first sheet. */
  readonly line: { readonly reason: string; readonly deadline: string | null };
  /** Done, while the letter stands under New: the read slot says it. Null under Earlier. */
  readonly done: (() => void) | null;
  /** The shipped Move › Ohbox: the sender's mail goes to the Ohbox from now on, and this letter goes there. */
  readonly toOhbox: () => void;
  /** Settle the lift and return to its existing folder. */
  readonly returnToOrigin?: () => void;
  /** Back where it came from, and the sender's address is not checked again. */
  readonly notAction: () => void;
  /** The three verbs' names, in the place's own words. */
  readonly words: { readonly done: string; readonly toOhbox: string; readonly notAction: string };
}

/** What a list says in the reading column while nothing is open. */
export interface ListBlank {
  readonly label: string;
  readonly hot: boolean;
}

export interface OffMirrorLetter {
  readonly message: EngineMessage;
  readonly body?: MessageBody;
  readonly retry?: () => void;
}

export interface ListMeeting {
  readonly offMirror?: OffMirrorLetter;
  readonly archiveHit?: EngineMessage | null;
  /** The list follows the reader's action if it removes this result. True takes over closing an acted-on letter. */
  readonly afterAction?: (message: EngineMessage) => boolean;
  readonly visit: ListVisit | null;
  readonly blank: ListBlank | null;
}

export const ListMeetingContext: Context<ListMeeting | null> = createContext<ListMeeting | null>(null);

/** The visit of exactly this letter, else null. A visit of another letter is never returned. */
export function useListVisit(openId: string | null): ListVisit | null {
  const meeting = useContext(ListMeetingContext);
  const visit = meeting?.visit ?? null;
  return visit !== null && openId !== null && visit.openId === openId ? visit : null;
}

/** undefined: no list stands above (the column says its own word). null: the list says nothing. */
export function useListBlank(): ListBlank | null | undefined {
  const meeting = useContext(ListMeetingContext);
  return meeting === null ? undefined : meeting.blank;
}

/** A place that presents its own reading cards supplies their Move through the same filing path as a list. */
export type ListMove = (message: EngineMessage, place: MoveTarget) => void;
export const ListMoveContext = createContext<ListMove | null>(null);

/** The list's selected row, where it stands outside the local mirror. */
export function useOffMirrorLetter(openId: string): OffMirrorLetter | null {
  const letter = useContext(ListMeetingContext)?.offMirror;
  return letter?.message.id === openId ? letter : null;
}

/** A Search result carried by this visit only. */
export function useArchiveHit(openId: string): EngineMessage | null {
  const hit = useContext(ListMeetingContext)?.archiveHit;
  return hit?.id === openId ? hit : null;
}

/**
 * A list knows which letter survives routing the current sender, including grouped rows. The scope "letter" takes
 * the row right below the letter that moved; without it the sender is walked past.
 */
export type StepPastSender = (
  letter: EngineMessage,
  open: (id: string | null) => void,
  scope?: "letter" | "sender",
) => void;
export const StepPastSenderContext = createContext<StepPastSender | null>(null);

export function nextOtherSender(rows: readonly EngineMessage[], index: number, sender: string) {
  const key = senderKey(sender);
  for (let i = index + 1; i < rows.length; i += 1) {
    if (senderKey(rows[i].from.address) !== key) return rows[i];
  }
  return null;
}
