import {
  pressVerdict,
  type MutationResult,
  type OhmailEngine,
  type PressVerdict,
} from "@ohmail/client-engine";

/** Only a refusal actually reported by a live press may stand down the matching ground notice. */
type FilingVerdict = PressVerdict & { refusalId?: string };

export function filingVerdict(receipt: MutationResult): FilingVerdict {
  const verdict = pressVerdict(receipt);
  return verdict.kind === "refused" ? { ...verdict, refusalId: receipt.id } : verdict;
}

/** A retry is an interim result. Listen for the final receipt of the same filing. */
export function moveRetry(single: boolean) {
  let onSettled: ((receipt: MutationResult) => void) | undefined;
  const retry = single
    ? new Promise<PressVerdict>((resolve) => {
        onSettled = (receipt) => resolve(filingVerdict(receipt));
      })
    : undefined;
  return { retry, onSettled };
}

function reports() {
  const listeners = new Set<() => void>();
  let ids = new Set<string>();
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: (): ReadonlySet<string> => ids,
    record(next: Set<string>) {
      ids = next;
      for (const listener of listeners) listener();
    },
  };
}

const byEngine = new WeakMap<OhmailEngine, ReturnType<typeof reports>>();

export function filingReports(engine: OhmailEngine) {
  let current = byEngine.get(engine);
  if (!current) {
    current = reports();
    byEngine.set(engine, current);
  }
  return current;
}

/** The outbox still owns the records. A restored session must see them again. */
export function markReported(engine: OhmailEngine, outcomes: readonly FilingVerdict[]): void {
  const refused = outcomes.flatMap((out) => (out.refusalId ? [out.refusalId] : []));
  if (!refused.length) return;
  const current = filingReports(engine);
  const previous = current.snapshot();
  const ids = new Set(refused);
  for (const entry of engine.abandoned()) {
    if (previous.has(entry.id)) ids.add(entry.id);
  }
  current.record(ids);
}
