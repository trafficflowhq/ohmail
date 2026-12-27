/**
 * THE PULL'S NUMBERS: how fast the first import goes and how long is left, said only once two minutes of samples
 * stand (`pull-rate.ts` refuses rather than guesses), and the import's connection while it is open: a drop in plain
 * words, its return once, until it drops again.
 */
import { useEffect, useRef, useState } from "react";
import {
  RATE_MIN_SPAN_MS,
  pullEtaMs,
  pullRate,
  pullRemaining,
  pullSampleStep,
  type PullSample,
} from "./pull-rate.js";

export interface PullInput {
  readonly mailboxId?: string | null;
  /** The import's own numerator. */
  readonly pulled: number;
  /** How much mail the server says is in the mailbox, once it has said. */
  readonly serverMessageCount: number | undefined;
  /** This install cannot reach the mailbox's server now. */
  readonly unreachable: boolean;
  /** The import's own end, before the stage's hold narrows it. */
  readonly importOver: boolean;
}

export interface Pull {
  /** Still to read, or `null` before the server has counted: no "0 still to read" over a running pull. */
  readonly remaining: number | null;
  readonly rate: number | null;
  readonly etaMs: number | null;
  /** Everything the server counted is in: no estimate is worked out any more. */
  readonly readAll: boolean;
  readonly reconnecting: boolean;
  readonly cameBack: boolean;
}

interface Reading {
  readonly key: string;
  readonly samples: PullSample[];
}

/** Samples stay comparable only while the mailbox has not dropped below the latest count seen. */
function comparableSamples(reading: Reading | undefined, key: string, pulled: number): PullSample[] {
  if (reading?.key !== key) return [];
  return pulled >= (reading.samples.at(-1)?.count ?? 0) ? reading.samples : [];
}

export function usePull({ pulled, mailboxId, serverMessageCount, unreachable, importOver }: PullInput): Pull {
  // The provider total can grow as more folders are opened. Compare only observations over the same range.
  const key = JSON.stringify([mailboxId, serverMessageCount]);
  const [reading, setReading] = useState<Reading>();
  const active = !importOver && !unreachable && serverMessageCount !== undefined;
  useEffect(() => {
    if (!active) {
      setReading(undefined);
      return;
    }
    // The monotonic clock: a corrected wall clock must not turn one burst into a full two-minute span.
    const now = performance.now();
    setReading((prev) => {
      const same = comparableSamples(prev, key, pulled);
      const last = same.at(-1);
      if (last?.count === pulled) return prev;
      return { key, samples: pullSampleStep(same, pulled, now) };
    });
  }, [active, key, pulled]);
  const wasUnreachable = useRef(false);
  const [cameBack, setCameBack] = useState(false);
  useEffect(() => {
    if (unreachable) setCameBack(false);
    else if (wasUnreachable.current) setCameBack(true);
    wasUnreachable.current = unreachable;
  }, [unreachable]);
  const rate = active ? pullRate(comparableSamples(reading, key, pulled)) : null;
  const remaining = importOver ? null : pullRemaining(serverMessageCount, pulled);
  const etaMs = pullEtaMs(remaining, rate);
  useEffect(() => {
    if (etaMs === null || reading === undefined) return;
    const expires = setTimeout(
      () => {
        setReading((prev) => (prev === reading ? undefined : prev));
      },
      Math.min(etaMs, RATE_MIN_SPAN_MS),
    );
    return () => clearTimeout(expires);
  }, [etaMs, reading]);
  return {
    remaining,
    rate,
    etaMs,
    readAll: typeof serverMessageCount === "number" && remaining === null,
    reconnecting: unreachable && !importOver,
    cameBack: cameBack && !importOver,
  };
}
