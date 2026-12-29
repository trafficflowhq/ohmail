/**
 * THE SCREENER'S CONTRACT: its three sections, what a shell hands beside the model, the place an invitation held in
 * the Screener stands in, and the two contexts its panes read. Nothing here draws; it compiles with no pane present,
 * so the calendar's link and the failure states build on it first.
 */
import type { AutoOptInControl } from "@ohmail/app-logic/screener/screener-suggest";
import type { UnsubscribeResult } from "@ohmail/wire";
import {
  createContext,
  useContext,
  useSyncExternalStore,
  type ComponentType,
  type ReactNode,
  type RefObject,
} from "react";
import type { NotOrganizingYet } from "@ohmail/app-logic/mail-state/mail-state";
import {
  NO_RUN,
  type NoAdvice,
  type ScreenerFacts,
  type screeningDegrade,
  type ScreenerState,
  type ScreenerView,
} from "@ohmail/app-logic/screener";
import { NONE, type None } from "../host/index.js";
import type { HeldParts, ScreenerJunk, ScreenerSuggest } from "./ports.js";

/** The three sections. With a Junk port handed, the third draws the provider's Junk folder instead of Spam. */
export type ScreenerSegment = "waiting" | "screened" | "spam";
export const SCREENER_SEGMENTS: readonly ScreenerSegment[] = ["waiting", "screened", "spam"];

/** The route's own word for the section: the frame's `sub` (`#/screener/screened`). Anything else is Waiting. */
export function segmentOf(sub: string | null): ScreenerSegment {
  return sub === "screened" || sub === "spam" ? sub : "waiting";
}

/** How many rows the Waiting section holds: waiting, decided and failed-at-the-gate letters together. */
export function waitingRowCount(model: ScreenerState): number {
  return (model.waiting?.length ?? 0) + (model.decided?.length ?? 0) + (model.failedAtGate?.length ?? 0);
}

/** The place an invitation held in the Screener stands in: one letter of the Waiting section. */
export interface HeldInvitationProps {
  readonly messageId: string;
}

/** The host’s editor and its sender-card action. */
export interface SubjectRulePartProps {
  readonly messageId: string;
  readonly senderAddress: string;
  readonly anchor: RefObject<Element | null>;
  readonly eligible: boolean;
  readonly cardOpen: boolean;
  readonly domainScope: boolean;
  readonly auditOpen: boolean;
  readonly onAudit: () => void;
  readonly open: boolean;
  readonly onOpen: () => void;
  readonly onClose: () => void;
  readonly onBack?: () => void;
  readonly children: (actions?: { subject?: ReactNode; seeAll?: () => void }) => ReactNode;
}

/**
 * WHAT A SHELL HANDS BESIDE THE MODEL. Every key is required: `none` is an answer, never a default. Keys arrive with
 * the pane that first reads them.
 */
export interface ScreenerBeside {
  /** The parts a held letter is drawn with, the same object the shell hands the reader; `none` draws its text. */
  readonly letters: HeldParts | None;
  /** Why the Screener is showing the whole folder while a mailbox's screening settings are unknown. */
  readonly windowNotice?: NonNullable<ReturnType<typeof screeningDegrade>>;
  /** The mail server's own Junk, read live; with it the third section is Junk, with `none` it is Spam. */
  readonly junk: ScreenerJunk | None;
  /** The suggestion run; `none` draws no control and spends nothing. */
  readonly suggest: ScreenerSuggest | None;
  readonly ownSuggest?: ReactNode;
  /** The server has no AI model: nothing is offered, and Settings says why. */
  readonly noModel?: boolean;
  /** The same running queue prices the next automatic batch shown in Settings. */
  readonly autoOptIn?: AutoOptInControl | null;
  /**
   * The one-click unsubscribe of a kept-out sender's letter, sent by the server on the person's press; `none` offers
   * no press. A refusal comes back as a throw carrying its code.
   */
  readonly unsubscribe: ((messageId: string) => Promise<UnsubscribeResult | null>) | None;
  /** A mailbox's name where the account has several (`short` on a narrow face); null where there is nothing to say. */
  readonly mailboxWord: (mailboxId: string, form?: "short") => string | null;
  /** The calendar's part for an invitation held in Waiting; `none` draws nothing in its place. */
  readonly invitation: ComponentType<HeldInvitationProps> | None;
  readonly subjectRule?: ComponentType<SubjectRulePartProps>;
  /** What the mail state knows: whether the queue may be called empty yet, and the mailboxes nothing organizes. */
  readonly facts: ScreenerFacts & { readonly notOrganizingYet: NotOrganizingYet | null };
  /** The frame's one undo door: true where it took something back. */
  readonly undo: () => boolean;
}

/** What a selection is kept for: each section, and the Junk folder's rows (named apart from Spam's senders). */
export type ScreenerPicked = ScreenerSegment | "junk";

/** What stands above both panes for the life of the frame. */
export interface ScreenerAboveValue {
  readonly model: ScreenerState;
  /** All the shell handed but the held letters' parts, which stand apart (`useHeldLetters`). */
  readonly beside: Omit<ScreenerBeside, "letters">;
  /** The sender open in each section, kept while the person walks between them. */
  readonly selected: (segment: ScreenerPicked) => string | null;
  readonly select: (segment: ScreenerPicked, id: string | null) => void;
  /**
   * Where the list stands now (`place/section`), or null once it has left. A change commits every decision still in
   * its undo window at once.
   */
  readonly standing: (where: string | null) => void;
  /** The list's view, written by the list after each draw and read by the reading column. */
  readonly cell: ViewCell;
}

/** One value, written by the list and read by the reading column, with nothing drawn again on the list's side. */
type ListView = ScreenerView & { readonly quarantine?: boolean };

export interface ViewCell {
  read(): ListView | null;
  write(view: ListView | null): void;
  subscribe(listener: () => void): () => void;
}

export function viewCell(): ViewCell {
  let value: ListView | null = null;
  const listeners = new Set<() => void>();
  return {
    read: () => value,
    write(next) {
      if (next === value) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const ScreenerAboveContext = createContext<ScreenerAboveValue | null>(null);

function useAbove(): ScreenerAboveValue {
  const value = useContext(ScreenerAboveContext);
  if (value === null)
    throw new Error("a pane of the Screener was drawn with nothing above it (ScreenerAbove)");
  return value;
}

/** The one model of the frame (never made here: `useScreenerModel` of app-logic, called once at seating). */
export function useScreener(): ScreenerState {
  return useAbove().model;
}

/** What the shell handed beside the model. Throws where no `ScreenerAbove` stands. */
export function useScreenerBeside(): Omit<ScreenerBeside, "letters"> {
  return useAbove().beside;
}

/**
 * The parts a held letter is drawn with (`ScreenerBeside["letters"]`), apart from the rest: they are the reader's,
 * and move whenever the open letter's file or picture door does, which draws the held letters again and nothing else
 * that reads the Screener.
 */
export const HeldLettersContext = createContext<HeldParts | None>(NONE);

export function useHeldLetters(): HeldParts | None {
  return useContext(HeldLettersContext);
}

/**
 * What the suggestion run knows about senders it has no advice for (a standing refusal, who it is buying for now);
 * `NO_RUN` where no run stands: nothing refuses and nothing is coming.
 */
export function useNoAdvice(): NoAdvice {
  const { suggest } = useAbove().beside;
  return suggest === NONE ? NO_RUN : suggest.noAdvice;
}

/** The list's view as the reading column reads it: null while no list stands. */
export function useListView(): ListView | null {
  const { cell } = useAbove();
  return useSyncExternalStore(cell.subscribe, cell.read, cell.read);
}

/** The selection per section and the list's standing. Throws where no `ScreenerAbove` stands. */
export function useScreenerAbove(): ScreenerAboveValue {
  return useAbove();
}
