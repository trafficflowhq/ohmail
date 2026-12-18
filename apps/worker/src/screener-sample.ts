import { decideScreener } from "@trafficflow/core/consent-placement";
import { sql } from "drizzle-orm";
import { dialect, pgOnly } from "@trafficflow/db/dialect";
import { silentLogger, type Logger } from "@trafficflow/core";
import { errorTokenOf } from "./health.js";
import { carryBinding } from "@trafficflow/db";
import { WaitingReader } from "@trafficflow/core/adapters/drizzle-repo";
import type { WorkerBinding } from "./start/bind.js";

export interface ScreenerSample {
  at: number;
  sampled: number;
  countMismatch: number;
  decisionMismatch: number;
}

type Sample = Awaited<ReturnType<WaitingReader["sampleWaiting"]>>;

export function compareWaiting({ count, listed, candidates }: Sample) {
  let decisionMismatch = 0;
  for (const candidate of candidates) {
    // The projection supplies share explicitly so the decision never needs mail content.
    const decision = decideScreener(candidate.facts as Parameters<typeof decideScreener>[0]);
    if (candidate.listed !== (decision.count === "active")) decisionMismatch++;
  }
  return { countMismatch: Number(count !== listed), decisionMismatch };
}

export function scheduleScreenerSample(tick: () => void) {
  let interval: ReturnType<typeof setInterval> | undefined;
  const first = setTimeout(() => {
    interval = setInterval(tick, 15 * 60_000);
    tick();
  }, 60_000);
  return () => {
    clearTimeout(first);
    if (interval) clearInterval(interval);
  };
}

export function createScreenerSampler(
  binding: WorkerBinding,
  stopped = () => false,
  logger: Logger = silentLogger,
) {
  const service = new WaitingReader();
  let cursor = 0;
  let running = false;
  let last: ScreenerSample | undefined;
  return {
    snapshot: () => last,
    async run(accounts: readonly string[]) {
      if (running || process.env.TF_SCREENER_SAMPLE === "0" || stopped()) return;
      running = true;
      try {
        const roster = [...new Set(accounts)].sort();
        const next = { sampled: 0, countMismatch: 0, decisionMismatch: 0, at: Date.now() };
        const now = new Date(next.at);
        for (let i = 0; i < Math.min(20, roster.length); i++) {
          if (stopped()) return;
          const accountId = roster[cursor % roster.length]!;
          cursor = (cursor + 1) % roster.length;
          const { db } = binding.forAccount(accountId);
          const sample = await db.transaction(
            async (tx) => {
              // This binding serializes the account's writes behind the sample.
              const d = dialect(db);
              await d.exec(tx, pgOnly(sql`select set_config('statement_timeout', '5s', true)`));
              await d.disableLocalJit(tx);
              return service.sampleWaiting({
                db: carryBinding(db, tx),
                accountId,
                now: () => now,
              });
            },
            { isolationLevel: "repeatable read", accessMode: "read only" },
          );
          const result = compareWaiting(sample);
          if (!sample.count && !sample.listed && !result.decisionMismatch) continue;
          next.sampled++;
          next.countMismatch += result.countMismatch;
          next.decisionMismatch += result.decisionMismatch;
        }
        last = next;
      } catch (err) {
        // A failed pass must not expose a partial reading or the failed statement.
        last = undefined;
        logger.warn("screener_sample_failed", { reason: errorTokenOf(err) });
      } finally {
        running = false;
      }
    },
  };
}
