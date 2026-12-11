import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  faultClassOf, isDbAcquireTimeout, isDbConnectionCap, type ApiFaultInput,
} from "@trafficflow/db/cloud";
import { isDatabaseStarting } from "./await-database.js";

const MAX_PENDING_FAULTS = 256;
const RETRY_BUDGET_MS = 30_000;
const FIRST_RETRY_MS = 250;
const MAX_RETRY_MS = 2_000;

interface PendingFault {
  row: ApiFaultInput & { id: string };
  expiresAt: number;
  resolve: () => void;
  reject: (error: unknown) => void;
}

/** Retry refusals through one writer per process. A retry uses the original id and timestamp. */
export function bufferBusyFaults(
  write: (faults: readonly PendingFault["row"][]) => Promise<void>,
  afterAnswer: ((work: Promise<unknown>) => void) | null,
  warn: (count: number, errorClass: string) => void,
): (fault: Omit<ApiFaultInput, "arm">) => Promise<void> {
  const pending: PendingFault[] = [];
  let running = false;

  const drain = async (): Promise<void> => {
    let delay = FIRST_RETRY_MS;
    try {
      while (pending.length > 0) {
        const batch = pending.slice();
        try {
          await write(batch.map((fault) => fault.row));
        } catch (err) {
          const retry = isDbAcquireTimeout(err) || isDbConnectionCap(err) || isDatabaseStarting(err);
          const now = performance.now();
          const dropped = retry ? batch.filter((fault) => fault.expiresAt <= now).length : batch.length;
          if (dropped > 0) {
            for (const fault of pending.splice(0, dropped)) fault.reject(err);
            warn(dropped, faultClassOf(err));
          }
          if (retry && pending.length > 0) {
            await wait(Math.min(delay, Math.max(0, pending[0]!.expiresAt - now)));
            delay = Math.min(delay * 2, MAX_RETRY_MS);
          }
          continue;
        }
        for (const fault of pending.splice(0, batch.length)) fault.resolve();
        delay = FIRST_RETRY_MS;
      }
    } finally {
      running = false;
    }
  };

  return (fault) => {
    if (pending.length >= MAX_PENDING_FAULTS) {
      return Promise.reject(new Error("the pending database fault buffer is full"));
    }
    const recorded = new Promise<void>((resolve, reject) => {
      pending.push({
        row: { ...fault, arm: "api", id: randomUUID() },
        expiresAt: performance.now() + RETRY_BUDGET_MS,
        resolve, reject,
      });
    });
    if (!running) {
      running = true;
      void drain();
    }
    afterAnswer?.(recorded);
    return recorded;
  };
}
