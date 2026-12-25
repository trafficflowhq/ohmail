import { epochOf, sameEpoch } from "../epoch.js";
import type { QuietFolder } from "./imap.js";
import type { FolderCursor, FolderOpenReason, FolderSkipPort } from "./imap-types.js";

/** A folder's full read begins again at the first poll after this time, whatever its keys say. */
export const FOLDER_SWEEP_MS = 11 * 60_000;
/** Up to this much earlier, each folder in its own measure, so that they do not all come due together. */
export const FOLDER_SWEEP_SPREAD_MS = 4 * 60_000;

/** The keys a folder is compared by, or `undefined` when the server left one out. */
export function folderKeysOf(
  from: { uidValidity?: unknown; uidNext?: number; highestModseq?: unknown }, messages: number | undefined,
): QuietFolder | undefined {
  const epoch = epochOf(from.uidValidity as bigint | undefined);
  const modseq = from.highestModseq == null ? "0" : String(from.highestModseq);
  if (!epoch.known || !from.uidNext || messages === undefined || modseq === "0") return undefined;
  return { uidValidity: epoch.value, uidNext: from.uidNext, messages, highestModseq: modseq };
}

/** FNV-1a: how much earlier a folder's next read begins. Spread, not secrecy. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** What the read of a folder judged the same came upon. */
export interface FolderFinds { arrived: boolean; gone: boolean; flagged: boolean }
type Verdict = "missed" | "raced" | "unresolved";

/**
 * Would the short cut have hidden what this read found? `was` are the keys the folder was judged by,
 * `now` what the server states after the read. A change it states now would have opened the folder on
 * the next visit: it only raced this one. Each find needs its OWN key to have moved: a new letter
 * raises the change counter too, so beside one a read mark is neither proven stated nor hidden.
 */
function verdictOf(was: QuietFolder, now: QuietFolder | undefined, found: FolderFinds): Verdict {
  if (now === undefined) return "unresolved";
  if (!sameEpoch(epochOf(was.uidValidity), epochOf(now.uidValidity))) return "raced";
  const counter = was.highestModseq !== now.highestModseq;
  const arrivals = now.uidNext - was.uidNext;
  const left = was.messages + arrivals - now.messages;
  if ((found.arrived && arrivals <= 0) || (found.gone && left <= 0) || (found.flagged && !counter)) return "missed";
  // UIDNEXT can skip numbers, so a count is exact only while it stands still.
  return (found.gone && arrivals > 0) || (found.flagged && (arrivals > 0 || left > 0)) ? "unresolved" : "raced";
}

/**
 * MAY A LARGE MAILBOX'S VISIT LEAVE THIS FOLDER ALONE? For a mailbox whose letters are read a window
 * at a time, where nothing remembers the folder's letters in memory.
 *
 * A folder is the same when its last sweep finished, the server states the UIDVALIDITY, UIDNEXT and
 * HIGHESTMODSEQ of that sweep, and holds as many letters as the STORE holds there. The count is the
 * store's own, never a remembered server count: a crash, a letter that failed, a move of ours half
 * done and an expunge that raised no HIGHESTMODSEQ all read as a different one. Anything else, or a
 * key that is missing, reads the folder as before.
 *
 * The answer is trusted for {@link FOLDER_SWEEP_MS} at most, on the host's steady clock and in the
 * host's memory: neither a clock set back nor a reconnect puts a read off, and a folder the process
 * has not read yet is read at its first poll.
 *
 * THE CHECK ON ITSELF: a folder judged the same and read anyway (always in `shadow`, at its turn in
 * `on`) must hold no change. When it does, the server is asked for the keys again before the visit
 * ends ({@link verdictOf}), so no question stays open for a reconnect to lose.
 */
export class FolderSkip {
  /** Folders judged the same in which this visit found something, and what. */
  private readonly finds = new Map<string, FolderFinds>();
  /** A read mark is a change only once the store says it changed one: the verdict waits for that. */
  private readonly flags = new Map<string, Verdict>();

  constructor(private readonly port: FolderSkipPort) {}

  /** The host's steady clock. */
  now(): number {
    return this.port.now();
  }

  /** May folders stay closed at all, or is every one opened and only counted? */
  get closes(): boolean {
    return this.port.mode() === "on";
  }

  private due(folder: string): boolean {
    const last = this.port.memory.swept.get(folder);
    return last === undefined
      || this.now() - last >= FOLDER_SWEEP_MS - hash(`${folder}\u0000${Math.floor(last)}`) % FOLDER_SWEEP_SPREAD_MS;
  }

  private async difference(
    keys: QuietFolder, prev: FolderCursor | undefined, held: () => Promise<number | null>,
  ): Promise<FolderOpenReason | null> {
    if (!prev || prev.uidNext === 0 || prev.scanNextUid !== 0 || prev.scanResetAfter !== undefined) return "unswept";
    if (!sameEpoch(epochOf(prev.uidValidity), epochOf(keys.uidValidity))) return "renumbered";
    if (prev.uidNext !== keys.uidNext) return "arrivals";
    if (prev.highestModseq !== keys.highestModseq) return "changed";
    return (await held()) === keys.messages ? null : "count";
  }

  /**
   * Is this folder the same, and may it stay closed? `held` is the store's count and is asked last;
   * `poll`: this visit may begin sweeps.
   */
  async skips(
    folder: string, keys: QuietFolder | undefined, prev: FolderCursor | undefined,
    held: () => Promise<number | null>, poll: boolean,
  ): Promise<boolean> {
    if (keys === undefined) {
      this.port.note("unstated");
      return false;
    }
    const { proofs } = this.port.memory;
    const difference = await this.difference(keys, prev, held);
    if (difference !== null) {
      // A sweep still open goes on under the answer it began with.
      if (difference !== "unswept") proofs.delete(folder);
      this.port.note(difference);
      return false;
    }
    if (this.closes && !(poll && this.due(folder))) {
      proofs.delete(folder);
      this.port.note("skipped");
      return true;
    }
    proofs.set(folder, keys);
    this.port.note(this.closes ? "due" : "same");
    return false;
  }

  /** A visit begins: what a broken-off one came upon is read, and asked about, again. */
  begins(): void {
    this.finds.clear();
    this.flags.clear();
  }

  /** A sweep of this folder began and its first window was read. */
  began(folder: string): void {
    this.port.memory.swept.set(folder, this.now());
  }

  /** What this visit's read of a folder came upon; only a folder judged the same is of interest. */
  found(folder: string, finds: FolderFinds): void {
    if ((finds.arrived || finds.gone || finds.flagged) && this.port.memory.proofs.has(folder)) this.finds.set(folder, finds);
  }

  /** The folders whose keys must be asked again before this visit ends. */
  get suspects(): readonly string[] {
    return [...this.finds.keys()];
  }

  /** The keys the server states after the read, `undefined` where it did not answer. */
  settle(folder: string, now: QuietFolder | undefined): void {
    const found = this.finds.get(folder);
    const was = this.port.memory.proofs.get(folder);
    this.finds.delete(folder);
    if (found === undefined || was === undefined) return;
    const verdict = verdictOf(was, now, found);
    if (found.arrived || found.gone) this.note(folder, verdict);
    else this.flags.set(folder, verdict);
  }

  /** The store changed a read mark this visit reported in the folder. */
  applied(folder: string): void {
    const verdict = this.flags.get(folder);
    this.flags.delete(folder);
    if (verdict !== undefined) this.note(folder, verdict);
  }

  private note(folder: string, verdict: Verdict): void {
    // An open question is asked again at the next poll.
    if (verdict === "unresolved") this.port.memory.swept.delete(folder);
    this.port.note(verdict);
  }
}
