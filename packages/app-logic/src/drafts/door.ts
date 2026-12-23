/**
 * WHAT DRAFTS IS HANDED BY ITS SEAT: the composer's and the send's own functions over the rows, never a second copy of
 * them. Drafts lists, asks and reports; whether a row may go, what a waiting send answers and the delete itself are the
 * door's.
 */
import type { EngineDraft } from "@ohmail/wire";
import { HELD_SEND_RECHECK_MS, type OhmailEngine, type PressVerdict } from "@ohmail/client-engine";

/** Why a Discard did nothing, said in its row. */
export type DiscardRefusalWhy = "still-sending" | "unknown-jar" | "cancel-unknown";

/** The row a Discard was refused for, stamped by the press: a second refusal on the same row is heard again. */
export interface DiscardRefusal {
  readonly draftId: string;
  readonly why: DiscardRefusalWhy;
  readonly at: number;
}

export type DiscardResult =
  PressVerdict | { kind: "blocked"; why: DiscardRefusalWhy } | { kind: "changed" } | { kind: "settled" };

export type DraftDiscardTarget = Pick<
  EngineDraft,
  "id" | "contentRevision" | "updatedAt" | "pendingCreate"
> & { readonly saveTicket?: string };

export function draftChanged(shown: DraftDiscardTarget, current: EngineDraft): boolean {
  return shown.contentRevision !== current.contentRevision || shown.updatedAt !== current.updatedAt;
}
export function draftWasSent(row: EngineDraft | undefined): boolean {
  return row?.status === "sent";
}

export type WithdrawResult = "none" | "withdrawn" | "placeholder-withdrawn" | "already_sent" | "unknown";

export interface DraftsDoor {
  listKey?(id: string): string;
  createdDraftId?(create: string): string | undefined;
  discardInReview?(row: EngineDraft): boolean;
  /** Opens a row: a reply as that reply where its letter is on this device, else in the composer. */
  open(d: EngineDraft): void;
  /** The hold's answer for a Discard: a running send or a store this browser cannot read refuses. */
  decide(draftId: string): { kind: "go" } | { kind: "refuse"; why: DiscardRefusalWhy };
  /** Takes back a send waiting on the row. `none`: nothing waited. */
  withdrawWaiting(draftId: string): Promise<WithdrawResult>;
  /** The delete, with every editor holding the row emptied and its send record released on a confirmed answer. */
  saving?(row: EngineDraft): string | undefined;
  saved?(id: string, ticket: string): EngineDraft | undefined;
  discard(draftId: string, shown?: DraftDiscardTarget): Promise<DiscardResult>;
  /** Opens a scheduled letter to read. Its appointment stands. */
  readScheduled(id: string): void;
  /** What has become of a letter opened as a scheduled one; `null`: not here, or a held send's own view. */
  scheduled?(id: string): ScheduledLetter | null;
  /** This device holds the files of an ended appointment. */
  filesHere?(id: string): boolean;
  cancelSchedule(id: string): void;
  /** Takes the appointment off, then opens the letter in the editor. */
  editScheduled(d: EngineDraft, opening?: () => void): void;
  resolve(id: string, outcome: "arrived" | "not_arrived"): void;
  sendAgain(d: EngineDraft): void;
  /** The letter this draft answers is on this device. */
  repliesHere(d: EngineDraft): boolean;
  /** Rows this browser holds by a send record. */
  readonly heldHere: ReadonlySet<string>;
  /** Rows a send waiting to go names. */
  readonly waiting: ReadonlySet<string>;
  /** Rows a send left Not sent, with the line it said. */
  readonly notSent: ReadonlyMap<string, string>;
}

/** `asking`: the cancel is on its way. `cancelling`: it waits for a connection, so the letter's time still runs. */
export interface ScheduledLetter {
  readonly row: EngineDraft;
  readonly stand: "scheduled" | "asking" | "cancelling" | "draft" | "sending" | "sent";
}

export function scheduledLetter(
  engine: Pick<OhmailEngine, "read" | "confirmedDraft" | "pendingMutations">,
  id: string,
): ScheduledLetter | null {
  const row = engine.read().get<EngineDraft>("draft", id);
  if (!row || row.status === "unverified") return null;
  if (row.status !== "draft") return { row, stand: row.status };
  const held = engine.confirmedDraft(id);
  // A cancel on its way to the server leaves the letter as the server has it.
  const waits = engine
    .pendingMutations()
    .some(({ mutation: m }) => m.kind === "draft_schedule_cancel" && m.draftId === id);
  if (waits) return { row: held ?? row, stand: "cancelling" };
  if (held?.status === "scheduled") return { row: held, stand: "asking" };
  // A plain status over a standing time is a send that has begun.
  return { row, stand: row.sendAt ? "sending" : "draft" };
}

/** A row that holds the only copy of a send nobody could confirm. */
export function isHeld(door: Pick<DraftsDoor, "heldHere" | "waiting">, d: EngineDraft): boolean {
  if (door.waiting.has(d.id)) return false;
  return d.status !== "draft" || door.heldHere.has(d.id);
}

/**
 * What a held row says, as a key of Drafts' words: inside the window the engine still checks the Sent folder; after
 * it, that the letter is not there; a send cut off on its way, that it was interrupted. An unreadable stamp reads as
 * past the window: the sentence that claims less.
 */
export function heldSentence(
  d: EngineDraft,
  now: Date,
): "heldChecking" | "heldNotInSent" | "heldInterrupted" {
  if (d.status === "sending") return "heldInterrupted";
  const at = Date.parse(d.updatedAt);
  const checking = Number.isFinite(at) && now.getTime() - at < HELD_SEND_RECHECK_MS;
  return checking ? "heldChecking" : "heldNotInSent";
}
