/**
 * EVERY WRITE OF THE STAGE GOES THROUGH HERE, and every write clears the cursor: the derivation, not the stage, says
 * where the flow stands. Record, then paint: the facts are read again BEFORE the cursor clears and `busy` drops, and
 * that wait is bounded, so a read that fails or never answers cannot hold a screen whose every control is off.
 *
 * Except on a re-run, where a cleared cursor is a loop (a finished account derives to "nothing to do"): a re-run's
 * success names its next screen, and a refusal stays on the screen with its sentence.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { OnboardingStep } from "../../doors/onboarding.js";
import type { Said } from "../connect/refusal.js";
import { onboarding, saidOfThrown, StageRefusal } from "./thrown.js";

/** How long a write waits for the read that makes it visible. Past it the stage paints over what the facts say. */
export const SETTLE_MS = 4_000;
/** A pending first-run write gets a visible slow state before its hard request bound. */
export const WRITE_SLOW_MS = 5_000;
/** No first-run write may keep the setup button disabled past this bound. */
export const WRITE_TIMEOUT_MS = 30_000;

/** One call of a write ran past its own bound: its request was cancelled, and its late answer is never read. */
export class CallTimedOut extends Error {
  constructor() {
    super("first-run call timed out");
  }
}

/**
 * ONE CALL, BOUNDED ON ITS OWN: the call gets a signal of its own, cancelled when the write's signal is or when the
 * bound passes. Past either, the promise has already rejected, so an answer that arrives late changes nothing.
 */
export async function boundedCall<T>(
  write: AbortSignal,
  call: (signal: AbortSignal) => Promise<T>,
  ms: number = WRITE_TIMEOUT_MS,
): Promise<T> {
  const request = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort = (): void => {};
  const ended = new Promise<never>((_, reject) => {
    onAbort = () => {
      request.abort();
      reject(write.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    };
    timer = setTimeout(() => {
      request.abort();
      reject(new CallTimedOut());
    }, ms);
  });
  if (write.aborted) onAbort();
  else write.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([call(request.signal), ended]);
  } finally {
    clearTimeout(timer);
    write.removeEventListener("abort", onAbort);
  }
}

export interface WritesInput {
  readonly step: OnboardingStep | null;
  readonly rerun: boolean;
  setAt(next: OnboardingStep | null): void;
  /** Read the facts again. */
  refresh(): Promise<void>;
  /** A second-factor dialog can be asked here: a factor refusal is then not "sign in again". */
  readonly factor: boolean;
}

export interface Writes {
  readonly busy: boolean;
  readonly slow: boolean;
  /** What the last refused write said; cleared by the next attempt and by a move. */
  readonly problem: Said | null;
  clear(): void;
  run(
    write: (signal: AbortSignal) => Promise<void>,
    keepCursor?: OnboardingStep,
    /** `boundsItsCalls`: the write bounds each of its calls itself (`boundedCall`), so the whole write has no bound. */
    opts?: { readonly stayOnFailure?: boolean; readonly boundsItsCalls?: boolean },
  ): Promise<boolean>;
}

export function useWrites({ step, rerun, setAt, refresh, factor }: WritesInput): Writes {
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const [problem, setProblem] = useState<Said | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      /* Clear before abort, so the run this ends sees it is no longer the current one. */
      const last = active.current;
      active.current = null;
      last?.abort();
    },
    [],
  );
  const run = useCallback(
    async (
      write: (signal: AbortSignal) => Promise<void>,
      keepCursor?: OnboardingStep,
      opts: { stayOnFailure?: boolean; boundsItsCalls?: boolean } = {},
    ) => {
      /* Where a failed write leaves a re-run: here, captured before the wait, so a screen left meanwhile is not restored. */
      const here = step;
      active.current?.abort();
      const controller = new AbortController();
      active.current = controller;
      /* Ownership of the presentation: only this run may clear or change what a later run set. */
      const current = (): boolean => active.current === controller;
      setBusy(true);
      setSlow(false);
      setProblem(null);
      const settle = async (): Promise<void> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([refresh(), new Promise<void>((done) => (timer = setTimeout(done, SETTLE_MS)))]);
        } catch {
          /* a read that failed is not a write that failed */
        } finally {
          clearTimeout(timer);
        }
      };
      let slowTimer: ReturnType<typeof setTimeout> | undefined;
      let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        slowTimer = setTimeout(() => {
          if (current()) setSlow(true);
        }, WRITE_SLOW_MS);
        const writePromise = write(controller.signal);
        if (opts.boundsItsCalls === true) await writePromise;
        else {
          const timeout = new Promise<never>((_, reject) => {
            timeoutTimer = setTimeout(() => {
              controller.abort();
              reject(new StageRefusal(onboarding("writeTimedOut")));
            }, WRITE_TIMEOUT_MS);
          });
          await Promise.race([writePromise, timeout]);
        }
        await settle();
        if (current()) setAt(keepCursor ?? null);
        return true;
      } catch (thrown) {
        if (current()) setProblem(saidOfThrown(thrown, factor));
        await settle();
        if (current()) setAt(rerun || opts.stayOnFailure === true ? here : null);
        return false;
      } finally {
        clearTimeout(slowTimer);
        clearTimeout(timeoutTimer);
        if (current()) {
          active.current = null;
          setSlow(false);
          setBusy(false);
        }
      }
    },
    [factor, refresh, rerun, setAt, step],
  );
  return { busy, slow, problem, clear: () => setProblem(null), run };
}
