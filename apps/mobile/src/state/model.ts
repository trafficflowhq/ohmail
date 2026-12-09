/**
 * The mail screens' row vocabulary — types and the few pure helpers they share. No data lives
 * here: the app renders exactly one world, the connected session's mirror, through the shared
 * selectors in `live.ts`; an unconnected app renders the connect flow, never sample mail. The
 * few words in here — the five destination names and the three pile titles — read from the copy
 * deck rather than literals: they are on screen, so they are copy, and a literal here was a
 * string no language but English could reach. The table maps a destination to a getter over the
 * deck, so a language switch is visible on the next read exactly as everywhere else.
 */
import { Copy } from "../copy";
import type { TagHueName } from "../theme/palette";

/* ------------------------------------------------------------------ types */

export type Place = "ohbox" | "reads" | "receipts";
export type Destination = Place | "screened" | "spam";
export type Scope = "sender" | "domain";
export type PileKind = "replyLater" | "setAside" | "resurface";
export type ScreenerSeg = "waiting" | "screened" | "spam";

/** A `seg` route param as a shelf, or `null` for anything else. */
export function screenerSegParam(raw: unknown): ScreenerSeg | null {
  return raw === "waiting" || raw === "screened" || raw === "spam" ? raw : null;
}

/** A `pile` route param as a pile, or `null` for anything else. */
export function pileParam(raw: unknown): PileKind | null {
  return raw === "replyLater" || raw === "setAside" || raw === "resurface" ? raw : null;
}

export interface Address {
  name: string;
  address: string;
}

/** One message inside a held bag or a conversation. Always its own identity. */
export interface Held {
  id: string;
  subject: string;
  time: string;
  body: string;
  trackerNote?: string;
  seen: boolean;
  /**
   * The row's lead line where it is not the subject: the account's own forward inside the
   * conversation it was forwarded from reads "Forwarded to <recipient>" (the reader's language),
   * the original standing above it. Absent on every other member — the subject leads.
   */
  face?: string;
}

/**
 * Protected content metadata, as the engine's wire carries it: a class of mail
 * (verification codes) whose body is stored redacted — there is nothing to
 * render behind the dots, and the policy sentence is the promise verbatim.
 */
export interface ProtectedInfo {
  kind: string;
  label: string;
  redactedNote: string;
  policy: string;
}

export interface Mail {
  id: string;
  place: Place;
  from: Address;
  /** An own-sent row's face, "Me → recipient" (the web's words); absent on every other row. */
  sentTo?: string;
  /** The account's own mail (its Sent copy, or a sender among its addresses); absent on others'. */
  ownMail?: true;
  /**
   * THE IDENTITY FACT (`MessageDTO.senderCheck`): the sender's name claims `brand`, and this address
   * is not one `brand` sends from. Absent on every other message. Drawn as the row's chip and the
   * reader's line, and a marked message's pictures wait for a press.
   */
  senderCheck?: { brand: string; domainShared: boolean; domain: string };
  /**
   * The address is `brand`'s own and its provider did not confirm the sender (`MessageDTO.senderCheck`
   * `unverified`): the reader's line only. No chip, nothing spoken on the row, no pictures held.
   */
  senderUnverified?: { brand: string };
  /**
   * The mail provider failed this letter's sender check (`MessageDTO.authVerdict`, a verdict the gate
   * screens on): the reader's line, before any claim. No chip, nothing spoken on the row.
   */
  senderFailed?: true;
  /**
   * A meeting invitation whose event ohmail cannot show, by its stored headers
   * (`MessageDTO.invitationWithoutEvent`). Absent on every other message.
   */
  invitationWithoutEvent?: true;
  subject: string;
  time: string;
  body: string;
  snippet?: string;
  hasAttachments?: boolean;
  imagesBlocked?: true;
  /** The lead and secondary people on a grouped Ohbox row. */
  rowPeople?: readonly Address[];
  /** The voices named by an Ohbox row and the address it can show for one voice. */
  rowByline?: { name: string; address: string | undefined; spokenName: string };
  additionalPeople?: number;
  /** The delivery mailbox's label, shown when the account has more than one mailbox. */
  mailboxLabel?: string;
  mailbox?: Address;
  unread: boolean;
  /** A filing after the last read (`landsOnFiledIn`) takes the reading line. */
  filedIn?: true;
  rationale?: string;
  trackerNote?: string;
  amount?: string;
  protected?: ProtectedInfo;
  /**
   * WHERE THIS MAIL ACTUALLY IS, set exactly when the surface showing it is HISTORY.
   *
   * History is a presentation over the mailbox rather than a folder, so nothing in it has moved:
   * the row wears the server's own folder as its place chip, and the message screen titles itself
   * History off this field's presence (`place` would say Ohbox about mail that is not there).
   * Absent everywhere else — every other list on this phone groups BY location, so there is
   * nothing for a chip to correct.
   */
  historyPlace?: string;
  /**
   * THE SERVER IS HOLDING THIS AT THE GATE — set exactly when the message's physical folder is
   * `ohmail/Screener`, whatever place it is being presented in.
   *
   * {@link Place} has three values and the Screener is not one of them, so gate-held mail fell
   * to the ohbox default and the reading screen titled it "Ohbox" — about mail the person is
   * being asked to make a decision on. The correction {@link historyPlace} makes for History,
   * this makes for the gate: the two are the only surfaces that show mail somewhere other than
   * where it lives, and both have to say so.
   */
  gateHeld?: true;
  /**
   * HOW MANY UNREAD MESSAGES ARRIVED SINCE THE PIN WENT UP — a resurfaced conversation's badge,
   * absent everywhere else. Set only by `liveOhbox`, from the engine's own `resurfacedThreads`,
   * so the phone and the web app answer the question once. Absent and zero are ONE state: a
   * conversation nobody wrote to has nothing to say, and a "0 new" chip on every pin is noise.
   */
  newSince?: number;
  /**
   * HOW MANY MESSAGES THE CONVERSATION HOLDS — absent where this row stands for one message.
   *
   * From the engine's own `threadSizeIndex` (the server's thread length where the mirror holds
   * the thread row), so the number beside a subject is the same one the web app's row shows.
   * `earlier` cannot answer it in a list: only the reading view fills that, which is why the
   * count was 0 on every row of every list.
   */
  threadCount?: number;
  /**
   * AN OHBOX ROW'S CONVERSATION — its key and every message it stands for, set only by `liveOhbox`
   * (the engine's `ohboxRows`). `id` stays the open target the verbs act on; the list keys on this.
   */
  rowKey?: string;
  memberIds?: readonly string[];
  /**
   * THE CONVERSATION'S SQUARES — one per message, oldest first (`unread`, `read`, `mine`), from
   * the engine's `threadMarksIndex`, set by `liveOhbox` alone; absent for a conversation of one.
   */
  marks?: readonly ("unread" | "read" | "mine")[];
  /** The tags this message carries, in the tag list's order; absent where it carries none. */
  tags?: readonly MailTag[];
  /**
   * The rest of the conversation, oldest → newest, excluding this message.
   * Rendered in full in the reading view — never summarised into a count.
   */
  earlier: Held[];
}

/** A tag as a row and the reader draw it: its name and the hue it paints (clamped). */
export interface MailTag {
  id: string;
  name: string;
  hue: TagHueName;
}

export interface PileItem {
  id: string;
  mailbox?: Address;
  messageId?: string;
  /** Every message the row covers, newest first: a conversation in Answer later or Parked. */
  memberIds?: readonly string[];
  title: string;
  subtitle?: string;
  preview?: string;
  resurfaceAt?: string;
}

export type ThemePref = "system" | "light" | "dark";

/* ---------------------------------------------------------------- helpers */

const DEST_LABEL: Record<Destination, () => string> = {
  ohbox: () => Copy.placeOhbox,
  reads: () => Copy.placeReads,
  receipts: () => Copy.placeReceipts,
  screened: () => Copy.destScreenOut,
  spam: () => Copy.placeSpam,
};

/** Past-tense name used in toasts and the suggestion line. */
export function destDone(d: Destination): string {
  return d === "screened" ? Copy.segScreened : DEST_LABEL[d]();
}
export function destLabel(d: Destination): string {
  return DEST_LABEL[d]();
}
export const DESTINATIONS: Destination[] = ["ohbox", "reads", "receipts", "screened", "spam"];

export function isPlace(d: Destination): d is Place {
  return d === "ohbox" || d === "reads" || d === "receipts";
}

export function domainOf(addr: string): string {
  return addr.split("@").pop() ?? addr;
}

export function pileTitle(kind: PileKind): string {
  return kind === "replyLater" ? Copy.replyLater : kind === "setAside" ? Copy.setAside : Copy.resurface;
}
