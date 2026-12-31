/**
 * WHAT A SHELL HANDS `write`, declared by what the screen calls of it and nothing more.
 *
 * The letter being written lives in ONE composition (the shell's): its words, its people, its files, its send. The
 * screen reads that composition as `Writing` and presses its doors; it never holds the letter in its own state and
 * never sends by itself. `WriteBeside` is the shell's pure helpers beside it (the screen takes types alone of the
 * client engine). `none` is a real answer everywhere: a control for a wire that is `none` is not drawn.
 */
import type { ComposeAttachment, EngineDraft, EngineMessage, MessageBody } from "@ohmail/wire";
import type { ComponentType } from "react";
import type { FromOption, SignatureState } from "@ohmail/client-engine";
import type { ComposeFields, ComposePlan } from "@ohmail/app-logic/writing/compose";
import type { ForwardSource } from "@ohmail/app-logic/writing";
import type { SupportSeed } from "@ohmail/app-logic/writing/composer-types";
import type { SendState, ShowSend } from "@ohmail/app-logic/writing/mail-send";
import type { OutgoingSend } from "@ohmail/app-logic/writing/shell-compose";
import type { ComposeElsewhere } from "@ohmail/app-logic/writing/compose-autosave";
import type { RichValue } from "@ohmail/app-logic/writing/rich-text";
import type { PaneProps } from "../frame/contract.js";
import type { WindowOpening } from "../frame/windows.js";
import type { None } from "../host/contract.js";
import type { QuotedHistoryControl } from "./text/history-ports.js";
import type { ReaderReply } from "../reader/ports.js";
import type { EditorMarks } from "./editor-controls.js";

export type { EditorLink, EditorMarks, MarkId, ParagraphStyle } from "./editor-controls.js";

export type { OutgoingSend, ReaderReply };

/* ---------------------------------------------------------------- the editor */

/** What an editor hands the screen once it stands: its marks, and the two moves the screen makes in the text. */
export interface EditorHandle {
  /** `none`: a plain editor; no strip and no "Aa" is drawn. */
  readonly marks: EditorMarks | "none";
  insert(
    text: RichValue,
    how: "replace" | "atCaret",
    options?: { preserveNativeSelection?: boolean; separateHistory?: boolean },
  ): void;
  /**
   * The keys to the text. It never scrolls what the editor stands in (the reading column counts a scroll under a
   * resting pointer as the person's reading), and every call says so.
   */
  focus(how: { readonly preventScroll: true; readonly atEnd?: boolean }): void;
}

export interface EditorProps {
  readonly value: RichValue;
  readonly onChange: (next: RichValue) => void;
  readonly label: string;
  readonly quotedHistory?: QuotedHistoryControl;
  readonly placeholder: string;
  /** False while a send is in flight: the words stay, input is refused. */
  readonly editable: boolean;
  readonly focusAtMount: boolean;
  /** A new document in an already mounted composer. */
  readonly replacingLetter?: boolean;
  /** Mod+Enter inside the text. Mod+Shift+Enter is left to the app's binding (Send + Done). */
  readonly onSendKey?: () => void;
  /** Escape the editor did not take, where the containing place handles it. */
  readonly onLeaveKey?: () => void;
  readonly onHandle: (handle: EditorHandle | null) => void;
}

export type WriteEditor = ComponentType<EditorProps> & { preload?: () => Promise<void> };

/** What a shell hands `writeEntry`: the editor (the rich one, or the phone's plain one). */
export interface WriteParts {
  readonly editor: WriteEditor;
}

/** The screen a shell registers: the new letter for the place `write`, and the reply for the reader's slot. */
export interface WriteEntry {
  readonly Letter: ComponentType<PaneProps>;
  readonly reply: ReaderReply;
}

/** Who a letter goes from, as the composition resolved it (the From line, the wire and the ceiling agree). */
export interface WriteFrom {
  readonly mailboxId: string | null;
  readonly address: string | null;
  readonly choices: readonly FromOption[];
  readonly substituted: boolean;
  readonly substitutedFrom: string | null;
  readonly maxMessageBytes: number | null;
  readonly domainMatched: boolean;
}

/** A reply's people as the person edited them; `null` in `Writing.replyEnvelope`: the computed audience. */
export interface WriteEnvelope {
  readonly to: string;
  readonly cc: string;
  readonly bcc: string;
}

/** One sentence key of a forward's files (the shell's `forwardFiles` words), with the byte counts it names. */
export interface ForwardLineKey {
  readonly key: string;
  readonly bytes?: Readonly<Record<string, number>>;
}

/** The files that came with a forward, as the composition plans them. */
export interface WriteForwardFiles {
  readonly plan: {
    readonly rows: readonly {
      readonly id: string;
      readonly filename: string;
      readonly sizeBytes: number;
      /** Drawn inside the original's text (a picture in its body). */
      readonly inline: boolean;
      readonly removable: boolean;
    }[];
    readonly line: ForwardLineKey | null;
    readonly refusal: ForwardLineKey | null;
  };
  readonly onRemove: (id: string) => void;
  readonly said: boolean;
}

/** A person a reply goes to, as the letter it answers names them. */
export interface WritePerson {
  readonly name: string | null;
  readonly address: string;
  /** The answer goes here because the letter asks for it (`Reply-To`), or to somebody the letter does not propose:
   * the address is said beside the name. */
  readonly elsewhere?: true;
}

/**
 * The reply's people, subject, sender and send state as planned by the shell.
 * The shell uses the same helpers when building the send.
 */
export interface WriteReply {
  readonly messageId: string;
  readonly mode: "reply" | "forward";
  /** Automatic restoration under a message keeps focus in the reader. */
  readonly focusOnOpen?: boolean;
  /** Who it goes to while the people are folded; `forward`: nobody yet, the person names them. */
  readonly audience: { readonly to: readonly WritePerson[]; readonly cc: readonly WritePerson[] } | "forward";
  /** The author, answered because the address the letter asks for cannot be read for certain; absent: no such doubt. */
  readonly insteadOfAsked?: WritePerson;
  /** The three lines as they open when the person changes the people: what the fold named. */
  readonly seed: WriteEnvelope;
  /** What does not parse in the person's lines, by line, as the send's plan reads them. */
  readonly invalid: {
    readonly to: readonly string[];
    readonly cc: readonly string[];
    readonly bcc: readonly string[];
  };
  /** The subject it goes with; a forward's is the original's and is not written over. */
  readonly subject: { readonly value: string; readonly editable: boolean };
  readonly from: WriteFrom;
  readonly send: SendState;
  readonly saveRefused?: boolean;
  readonly missingFiles?: { readonly names: readonly string[]; readonly remove: () => void };
  /** Why Send rests, as the send's own gate reads the reply as it would go now; null: it may go. */
  readonly refusal: "locked" | "too_long" | "needs_content" | "incomplete" | null;
  /** The row of this reply's send nobody confirmed (a reply only): its two answers are offered. */
  readonly held: string | null;
}

/** What a new letter's draft is made of: the person's words, the address it goes from and its subject. */
export interface LetterWords {
  readonly text: string;
  readonly mailboxId: string | null;
  readonly subject: string;
}

/** The one-press draft (today's `DraftReplyControl`). */
export interface WriteDraftControl {
  readonly preview?: string;
  /** The host can offer a purchase. */
  readonly offered: boolean;
  readonly phase: "closed" | "offered" | "running";
  readonly messageId: string | null;
  /** What one press costs, in credits: said before the press. */
  readonly cost: number;
  /** One sentence about the current state, already worded, or null. */
  readonly notice: string | null;
  readonly open: (messageId: string) => void;
  readonly cancel: () => void;
  readonly confirm: () => void;
  /** The offer and the purchase in one press (its cost is said on the control before it); `own`: the reply's words. */
  readonly press: (messageId: string, own: RichValue, fullConversation?: boolean) => void;
  /** A draft made of the person's own words, in one press as `press`. `none`: the host has no door for it; not offered. */
  readonly fromText:
    ((messageId: string, text: string, own: RichValue, fullConversation?: boolean) => void) | None;
  /** A new letter drafted from the person's words, as `fromText`; `none` exactly with it. */
  readonly letter: ((words: LetterWords, own: RichValue) => void) | None;
  /** The new letter's place among the drafts' letters: `messageId` while its draft is out, and its entry of `own`. */
  readonly letterId: string;
  /** The person's own text in each reply a draft landed over, by the letter's id: kept by the composition, not past a
   * reload; a draft on another letter never touches it. */
  readonly own: ReadonlyMap<string, WriteOwnText>;
  /** The two texts as they stand now, kept for their letter when the person changes tabs. */
  readonly keep: (own: WriteOwnText) => void;
}

/** The person's own text beside the draft that landed over it, and which of the two the reply shows. */
export interface WriteOwnText {
  readonly messageId: string;
  readonly yours: RichValue;
  readonly draft: RichValue;
  readonly shown: "yours" | "draft";
}

/** The one-press draft and its credit state. */
export interface WriteDraftChrome {
  readonly control: WriteDraftControl;
  /** The account's last refusal was an empty balance: no price is said. */
  readonly noCredits?: boolean;
}

/** The refusal a discard came back with (today's `DiscardRefusal`). */
export interface WriteDiscardRefusal {
  readonly draftId: string;
  readonly why: "still-sending" | "unknown-jar" | "cancel-unknown";
  readonly at: number;
}

/**
 * THE COMPOSITION, AS THE SCREEN READS IT: a structural subset of the shell's composer record (`useShellCompose`),
 * member for member with the same names, plus the members the shell's adapter derives as today's shell does.
 */
export interface Writing {
  /* The letter. */
  readonly compose: ComposeFields;
  /** The new-letter send's stable Ohbox landing row, while it is pending or showing its sent card. */
  readonly composeLandingRequested?: boolean;
  readonly composeLanding?:
    (import("@ohmail/app-logic/writing/writing-of").ComposeLanding & { readonly body: MessageBody }) | null;
  /** The live binding changes when another letter takes the same composer. */
  readonly composeEpochNow?: () => number;
  /** The new letter's files, read and set over the letter as it stands, ahead of the screen. */
  readonly composeAttached: {
    now(): readonly ComposeAttachment[];
    set(next: ComposeAttachment[]): void;
  };
  /** The files of the new letter, and of the open reply, on the account's server; absent where no composition holds any. */
  readonly composeFiles?: Pick<
    import("@ohmail/app-logic/writing/draft-files").DraftFilesHere,
    "waiting" | "read"
  >;
  readonly replyFiles?: Pick<
    import("@ohmail/app-logic/writing/draft-files").DraftFilesHere,
    "waiting" | "read"
  >;
  readonly onComposeFields: (next: ComposeFields) => void;
  /** A file pick was accepted into the letter, before its bytes are read: the person's change, as `onComposeFields`. */
  readonly onComposeFilesAccepted?: () => void;
  readonly offeredDraft?: EngineDraft;
  readonly takeOfferedDraft?: (id: string) => Promise<void>;
  readonly plan: ComposePlan;
  readonly composeFrom: WriteFrom;
  /** The letter's row moved on another device (sent, deleted or changed there), or null. */
  readonly composeElsewhere: ComposeElsewhere | null;
  readonly composeSaveRefused: boolean;
  /** The letter came back from the last session. */
  readonly composeResumed: boolean;
  /** The letter has a draft row. */
  readonly composeStored?: boolean;
  readonly restoreDeletedDraft?: () => void;
  readonly composeWaitNote: string | null;
  readonly composeCloseRefusal: string | null;
  readonly composeHistoryTarget?: { readonly messageId: string; readonly forward: boolean } | null;
  readonly loadQuotedHistory?: (
    messageId: string,
    forward: boolean,
  ) => ReturnType<QuotedHistoryControl["load"]>;
  readonly composeForwardFiles: WriteForwardFiles | null;
  readonly composeForwardSelection?: {
    readonly pending: readonly ForwardSource[];
    readonly note: string;
    readonly remove: (id: string) => void;
    readonly retry?: () => void;
  } | null;
  /** Send now, or at `sendAt` (an ISO instant). The composition's gate decides; a press is never "sent". */
  readonly sendCompose: (sendAt?: string) => void;
  readonly closeCompose: () => void;
  readonly detachingCompose?: boolean;
  readonly detachCompose?: (id: string, open: WindowOpening["open"]) => Promise<boolean>;
  readonly discardKeepsCompose: () => "held" | "unknown" | null;

  /* The reply. */
  readonly replyTo: string | null;
  readonly replyMode: "reply" | "forward";
  readonly replyAll: boolean;
  readonly replyBody: RichValue;
  readonly onReplyBody: (next: RichValue, choice?: WriteOwnText) => void;
  readonly replyEnvelope: WriteEnvelope | null;
  readonly setReplyEnvelope: (next: WriteEnvelope | null) => void;
  readonly replyFromId: string | null;
  readonly setReplyFromId: (id: string | null) => void;
  readonly replySig: SignatureState;
  readonly onReplySig: (next: SignatureState) => void;
  readonly replySubjectEdit: string | null;
  readonly onReplySubject: (subject: string) => void;
  readonly replyAttachments: readonly ComposeAttachment[];
  /** The reply's files as last set, ahead of the screen. */
  readonly replyAttachmentsNow: () => readonly ComposeAttachment[];
  readonly setReplyAttachments: (next: ComposeAttachment[]) => void;
  readonly replyForwardFiles: WriteForwardFiles | null;
  readonly replyBook: readonly { readonly name: string | null; readonly address: string }[];
  readonly replySendState: (lane: string) => SendState;
  /**
   * A letter that shows its send registers the send's lane while it stands (the send machine's `showing`): the one
   * machine then says the send's ending on that letter's line, and in the frame's report only where no letter shows it.
   */
  readonly showSend: ShowSend;
  readonly heldReplyRow: (messageId: string) => string | null;
  readonly sendReply: (messageId: string, sendAt?: string) => void;
  readonly plannedReply?: EngineDraft;
  /** A reply planned here has not reached the server yet: the next one is planned after it. */
  readonly planWaits?: boolean;
  readonly editScheduled: (draft: EngineDraft) => void;
  /**
   * SEND + DONE for the reply to a letter: the same send, and the letter filed once the send is confirmed. Asked at
   * every render, of the letters as the Ohbox shows them; `null`: it is not offered there (nothing to finish), and
   * neither its verb nor its key acts.
   */
  readonly sendReplyAndDone: (messageId: string) => (() => void) | null;
  readonly openReply: (messageId: string, all?: boolean) => void;
  readonly openForward: (messageId: string, seed?: EngineMessage) => void;
  readonly forwardSelection?: (
    messages: readonly EngineMessage[],
    conversations?: readonly string[],
  ) => Promise<boolean>;
  readonly confirmForward: () => void;
  readonly forwardAsk: string | null;
  readonly closeReply: () => void;
  /**
   * UNDO SEND, inside the send's window (`SendState.undoUntil`): the reply or forward to this letter, and the new
   * letter. Nothing is sent, and the words stand in their editor as they were written.
   */
  readonly undoReplySend: (messageId: string) => void;
  readonly undoComposeSend: () => void;
  /**
   * THE MESSAGE ON ITS WAY on a lane (the letter's id for a reply, `fwd:` and it for a forward, the new letter's own
   * lane), as it was pressed, with what its send says now: the thread draws it as a message from the press on. Null:
   * none is drawn.
   */
  readonly outgoing: (lane: string) => OutgoingSend | null;
  /** Edit, on a message that was not sent or waits offline: it leaves the thread and stands in its editor again. */
  readonly editOutgoing: (lane: string) => void;
  /** The page is being left while the lane's send waits out its window: it goes now, as a plain Send would. */
  readonly sendOutgoingNow: (lane: string) => void;

  /* Shared. */
  readonly discardRefusal: WriteDiscardRefusal | null;
  readonly resolveHeldSend: (draftId: string, outcome: "arrived" | "not_arrived") => void;
  readonly draftReply: WriteDraftControl;
  readonly draftReplyChrome: WriteDraftChrome;
  readonly openDraft: (draft: EngineDraft, files?: ComposeAttachment[]) => void;
  readonly writeTo: (address: string, name?: string) => void;
  readonly writeSupport?: (seed: SupportSeed) => void;

  /* Derived by the shell's adapter, as today's shell derives them for its views. */
  /** The reply open on a letter, planned; null: none is open, or its letter is not known here. */
  readonly reply: WriteReply | null;
  readonly composeSend: SendState;
  /** The composer is back on the same message after its send moved to the sidebar. */
  readonly composeReopenedSending: boolean;
  /** Send is locked by a send this letter cannot see the end of: the sentence that says so. */
  readonly composeLocked: { readonly sentence: string } | null;
  /** The letter's row, while its send is not confirmed: the two answers resolve it. */
  readonly composeHeld: { readonly draftId: string } | null;
  /** Files the last session could not keep across the restart; null: none lost. */
  readonly composeFilesNotKept: number | null;
  readonly replyFilesNotKept: number | null;
  /** The time this letter was to go at before it was taken back to edit; null: none. */
  readonly plannedBefore: () => string | null;
  /** The account's signatures by mailbox; `unknown` until the consent row is read. */
  readonly signatures:
    | {
        readonly text: Readonly<Record<string, string>>;
        readonly html: Readonly<Record<string, string>>;
      }
    | "unknown";

  /* The two doors that discard with Undo. */
  readonly discardCompose: () => void;
  readonly discardReply: () => void;
  /* Taking the signature off this letter, or off this reply: each with its Undo. */
  readonly removeComposeSig: () => void;
  readonly removeReplySig: () => void;
}

export type { RecipientMoveInput, RecipientMoveOutput, RecipientRow, WriteBeside } from "./ports-beside.js";
