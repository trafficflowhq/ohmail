import type { Logger } from "@trafficflow/core";

/** Postgres' two "run this transaction again" answers: a deadlock's victim, a serialization failure. */
const RUN_AGAIN_CODES: ReadonlySet<string> = new Set(["40P01", "40001"]);

export function askedToRunAgain(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = e?.code ?? e?.cause?.code;
  return typeof code === "string" && RUN_AGAIN_CODES.has(code);
}

/** A wait that never keeps a process alive. */
export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => { (setTimeout(resolve, ms) as { unref?: () => void }).unref?.(); });
}

/**
 * The waits between the tries: one try, then one more after each. Postgres has already spent its deadlock
 * timeout before it kills a victim; these only let the other party commit first.
 */
export const RUN_AGAIN_WAITS_MS: readonly number[] = [50, 200, 800];

/**
 * A TRANSACTION RUN AGAIN WHEN POSTGRES ASKS FOR IT: the victim's try is rolled back whole, so nothing of it was
 * written, and the next decides from the rows as they then stand. Only for an `attempt` that does nothing outside
 * its transaction, and that reads again whatever it decides from. Any other error, and the last try's, is thrown as it is.
 */
export async function runAgain<T>(
  log: Pick<Logger, "warn">, event: string, facts: Record<string, string>, attempt: () => Promise<T>,
): Promise<T> {
  for (let tried = 0; ; tried += 1) {
    try {
      return await attempt();
    } catch (err) {
      const wait = RUN_AGAIN_WAITS_MS[tried];
      if (wait === undefined || !askedToRunAgain(err)) throw err;
      log.warn(event, { ...facts, attempt: tried + 1, err });
      await delay(wait);
    }
  }
}
