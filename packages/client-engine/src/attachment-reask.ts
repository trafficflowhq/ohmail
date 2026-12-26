/**
 * A FILE, OR A LETTER'S LIST OF FILES, THAT DID NOT COME IS ASKED FOR AGAIN BY ITSELF, and this decides when: one
 * record for each list and each part, one budget ({@link REASK_MAX} after the first ask, {@link PART_REASK_DELAYS_MS}
 * after each failure), whoever wanted it. Only what can pass is asked again: the wire failed, the mailbox was busy
 * past the line's wait, the mail server did not answer or was at its limit. A refusal somebody answered is not.
 *
 * NO TIMER HERE. {@link Reasks.due} comes on the surface's own sync cadence, after a sync that succeeded, so a device
 * without a line spends nothing of the budget; {@link Reasks.armed} tells the surface that one became due sooner than
 * its next sync. What the WIRE failed need not wait out its step once: the first sync the server answers after the
 * failure takes it early ({@link Reasks.answered}), and again only after the line was lost in between.
 */
import { attachmentFaultClass } from "./attachment-fault.js";
import { PART_REASK_DELAYS_MS } from "./engine/attachment-items.js";
import { MutationRejectedError } from "./types.js";
import { REASK_MAX, wireFailed } from "./wire-reask.js";

/** What is known of an ask that failed, in the adapter's own classification. */
export interface AskFault {
  readonly error: string;
  readonly code: string | null;
  readonly retryable: boolean;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
}

/** A throw nobody classified never established a refusal, so a person may ask again; nothing else does. */
export function askFaultOf(err: unknown): AskFault {
  const rejected = err instanceof MutationRejectedError ? err : null;
  return {
    error: err instanceof Error ? err.message : String(err),
    code: rejected ? rejected.code : null,
    retryable: rejected ? rejected.retryable : true,
    status: rejected ? rejected.status : null,
    retryAfterMs: rejected ? rejected.retryAfterMs : null,
  };
}

/** Can what failed pass without anybody doing something? A rate limit only where the server says for how long. */
function passes(fault: AskFault): boolean {
  if (!fault.retryable) return false;
  if (wireFailed(fault.code)) return true;
  const side = attachmentFaultClass(fault.code, fault.status);
  return side === "busy" || side === "unreachable" || side === "server_busy"
    || (fault.status === 429 && fault.retryAfterMs !== null);
}

interface Reask {
  spent: number;
  /** When its next ask is due; null while that ask is on its way, or where nothing is asked by itself any more. */
  at: number | null;
  /** The server named a time before which it wants no other ask, whoever wants it. */
  notBefore: number;
  wire: boolean;
  /** The next answered sync may take it before it is due. */
  early: boolean;
  again: () => void;
}

export class Reasks {
  private readonly held = new Map<string, Reask>();
  /** Told when something new waits: the surface's cadence may be slower than {@link nextAt}. */
  armed: (() => void) | null = null;

  constructor(private readonly now: () => number) {}

  /** An ask failed. True: `again` makes the next one, and until then the failure is not final. */
  failed(key: string, fault: AskFault, again: () => void): boolean {
    const was = this.held.get(key);
    const spent = was?.spent ?? 0;
    const wire = wireFailed(fault.code);
    const over = spent >= REASK_MAX || !passes(fault);
    const notBefore = this.now() + (fault.retryAfterMs ?? 0);
    this.held.set(key, {
      spent: spent + 1, notBefore, again, wire, early: wire && (was?.early ?? true),
      at: over ? null : Math.max(notBefore, this.now() + PART_REASK_DELAYS_MS[spent]!),
    });
    if (!over) this.armed?.();
    return !over;
  }

  waits(key: string): boolean {
    return (this.held.get(key)?.at ?? null) !== null;
  }

  /**
   * A person wants it: `ask` goes now, with the whole budget before it again. Only the server's own time is kept: what
   * it wants no ask for yet goes when that is over ({@link waits}).
   */
  press(key: string, ask: () => void): void {
    const was = this.held.get(key);
    this.held.delete(key);
    if (!was || was.notBefore <= this.now()) return ask();
    this.held.set(key, { ...was, spent: 0, at: was.notBefore, again: ask });
    this.armed?.();
  }

  /** Over for this part, or for a letter's list and with it for every part of the letter. */
  forget(key: string): void {
    for (const one of [...this.held.keys()]) if (one === key || one.startsWith(`${key}:`)) this.held.delete(one);
  }

  forgetAll(): void {
    this.held.clear();
  }

  /** The surface synced: ask what is due. */
  due(): void {
    const now = this.now();
    for (const reask of [...this.held.values()]) if (reask.at !== null && reask.at <= now) this.take(reask);
  }

  /** The server answered a sync: what the wire failed may go before its time, once until the line is lost again. */
  answered(): void {
    for (const reask of [...this.held.values()]) {
      if (reask.at === null || !reask.early) continue;
      reask.early = false;
      this.take(reask);
    }
  }

  /** A sync found no line. */
  lineLost(): void {
    for (const reask of this.held.values()) reask.early = reask.wire;
  }

  /** When the next one is due, or null. */
  nextAt(): number | null {
    const times = [...this.held.values()].flatMap((reask) => (reask.at === null ? [] : [reask.at]));
    return times.length === 0 ? null : Math.min(...times);
  }

  private take(reask: Reask): void {
    reask.at = null;
    reask.again();
  }
}
