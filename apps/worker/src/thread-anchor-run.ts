import type { Logger } from "@trafficflow/core";
import type { repairThreadAnchors } from "@trafficflow/core/adapters/drizzle-repo";
import { DatabaseFaultError } from "@ohmail/organizer/dead-letter";

type ReportStep = NonNullable<Parameters<typeof repairThreadAnchors>[4]>;
type Step = Parameters<ReportStep>[0] | "audit" | "queue";

class AnchorRepairFault extends DatabaseFaultError {
  constructor(
    readonly step: Step,
    cause: unknown,
  ) {
    super("threadRepair." + step, cause);
    // The event store retains the error class even when it omits extra fields.
    this.name = "ThreadRepair_" + step;
  }
}

export function reportAnchorFailure(log: Logger, accountId: string, error: unknown) {
  const err = error instanceof AnchorRepairFault ? error : new AnchorRepairFault("queue", error);
  log.error("thread_anchor_repair_failed", { accountId, repairStep: err.step, err });
}

export async function anchorRun(
  log: Logger,
  work: (
    step: (next: Step) => void,
    progress: NonNullable<Parameters<typeof repairThreadAnchors>[3]>,
  ) => Promise<void>,
) {
  const started = performance.now();
  let step: Step = "cursor";
  let repairOutcome: "page" | "cleanup" | "busy" | "failed" | undefined;
  let scanned = 0;
  let examined = 0;
  let changed = 0;
  try {
    await work(
      (next) => {
        step = next;
      },
      (counts, outcome) => {
        repairOutcome = outcome;
        ({ scanned, examined, changed } = counts);
      },
    );
  } catch (error) {
    const fault = new AnchorRepairFault(step, error);
    if (fault.step !== "audit") repairOutcome ??= "failed";
    throw fault;
  } finally {
    const ms = performance.now() - started;
    const durationBucket =
      ms < 50
        ? "under_fifty_ms"
        : ms < 250
          ? "under_quarter_second"
          : ms < 1000
            ? "under_second"
            : ms < 2000
              ? "under_two_seconds"
              : "longer";
    if (repairOutcome)
      log.info("thread_anchor_repair_pass", { repairOutcome, scanned, examined, changed, durationBucket });
  }
}
