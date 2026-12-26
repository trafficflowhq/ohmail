/**
 * THE SHELL'S PURE HELPERS BESIDE THE COMPOSITION, as the screen calls them (`ports.ts` says what the composition
 * itself is). The screen takes types alone of the client engine.
 */
import type { SignatureState } from "@ohmail/client-engine";
import type { SenderNames } from "@ohmail/app-logic/writing/sender-names";
import type { SendState } from "@ohmail/app-logic/writing/mail-send";
import type { Pictures, SendSurface } from "@ohmail/app-logic/write/files";
import type { ComposedTime, ScheduleFiles } from "@ohmail/app-logic/write/later";
import type { HostDevice } from "../host/device.js";

export type RecipientRow = "to" | "cc" | "bcc";
export interface RecipientMoveInput {
  readonly rows: { readonly to: string; readonly cc: string; readonly bcc: string };
  readonly move: {
    readonly entry: string;
    readonly from: RecipientRow;
    readonly to: RecipientRow;
    readonly before: number | null;
  };
}
export type RecipientMoveOutput = { readonly to: string; readonly cc: string; readonly bcc: string } | null;

export interface WriteBeside {
  /** The one question of a mailbox that sends without a name, and its answer. Absent: no such question is asked. */
  readonly senderNames?: SenderNames;
  /** The session's storage scope: whose letter this is. Required; never defaulted. */
  readonly scope: string;
  readonly online: () => boolean;
  /** The send line's sentence key for a send state, or null for none (today's `sendLine`). */
  readonly sendLine: (
    send: SendState,
    long: boolean,
  ) => { readonly tone: "pending" | "warn" | "error"; readonly key: string } | null;
  /** The values the send line's sentences name (today's `sendLineValues`): the ceiling as the too-long line says it. */
  readonly sendLineValues: () => { readonly size: string };
  readonly lines: {
    split(value: string): { chips: string[]; tail: string };
    join(chips: readonly string[], tail: string): string;
    move(move: RecipientMoveInput): RecipientMoveOutput;
    refused(raw: string, focused: boolean, invalid: string[]): string[];
  };
  readonly suggest: (
    typed: string,
    taken: readonly string[],
  ) => readonly { readonly name: string; readonly address: string; readonly they: boolean }[];
  readonly later: {
    options(now: number): readonly { readonly id: string; readonly at: string }[];
    /** The earliest instant a time may be picked at (now and a few minutes). */
    floor(now: number): number;
    label(at: string): string;
    /** The first whole minute at the floor, as a local "YYYY-MM-DDTHH:MM" that books past the floor. */
    seed(now: number): string;
    /** A typed local "YYYY-MM-DDTHH:MM" in the person's zone; null: not a clock. */
    compose(value: string, notBefore: number): ComposedTime | null;
    /** The person's zone, as it is named to them. */
    zone(): string;
    /** Whether a scheduled letter's files are kept, asked once `asking` is true; null: no answer. */
    useFiles(asking: boolean): ScheduleFiles | null;
  };
  readonly size: (bytes: number) => string;
  /**
   * The signature a letter carries under its text, as its send will seal it: the text, and the markup when the
   * mailbox's signature has formatting. Null: none (removed, written down to nothing, or none stored).
   */
  readonly signature: (
    state: SignatureState,
    mailboxId: string | null,
    stored: {
      readonly text: Readonly<Record<string, string>>;
      readonly html: Readonly<Record<string, string>>;
    },
  ) => { readonly text: string; readonly html: string | null } | null;
  /** How pictures are sent; `none`: as picked, and no quality control is drawn. */
  readonly pictures: Pictures;
  /** The desktop's own held-file pick, where its window supplies one. */
  readonly pickFile?: HostDevice["pickFile"];
  /** What this window can carry in one send, beside the sending mailbox's own ceiling. */
  readonly surface: SendSurface;
  /** The server meters drafting in credits: a draft's price is said before its press. False: none is charged. */
  readonly metered: boolean;
}
