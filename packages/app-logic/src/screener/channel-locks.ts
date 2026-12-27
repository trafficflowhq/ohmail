"use client";

/**
 * WHO LIVES, WHERE THE BROWSER HAS NO LOCKS: a page over plain http, a server on the home network. Tabs answer for the
 * names they hold on a channel; a name nobody answers for is granted. Weaker than a lock: a frozen tab does not
 * answer. Two tabs that ask for one name at once are told apart by a number, the lower one goes first.
 */

import type { PressLocks } from "./press-owner.js";

/** Long enough for an open tab to answer, a busy one too: only a press left by a tab that is gone waits for it. */
const ANSWER_MS = 2_000;
/** How soon a name that was answered for is asked for again: its tab may go without a word. */
const AGAIN_MS = 5_000;

type Word = { t: "who"; name: string; n: number } | { t: "here"; name: string } | { t: "gone"; name: string };

const isWord = (x: unknown): x is Word =>
  typeof x === "object" &&
  x !== null &&
  typeof (x as Word).name === "string" &&
  ["who", "here", "gone"].includes((x as Word).t);

/** `null` where a page cannot hear another: it is alone, or as good as. */
export function channelLocks(channel: string): PressLocks | null {
  if (typeof BroadcastChannel === "undefined") return null;
  const bus = new BroadcastChannel(channel);
  const held = new Set<string>();
  /** The names being asked for, by the number asked with, and what an answer does. */
  const asking = new Map<string, { n: number; taken: () => void }>();
  const waiting = new Map<string, Set<() => void>>();
  const wake = (name: string): void => {
    for (const go of [...(waiting.get(name) ?? [])]) go();
  };
  bus.onmessage = ({ data }: MessageEvent<unknown>) => {
    if (!isWord(data)) return;
    const mine = asking.get(data.name);
    if (data.t === "gone") return wake(data.name);
    if (data.t !== "who") return mine?.taken();
    if (held.has(data.name) || (mine !== undefined && mine.n <= data.n))
      bus.postMessage({ t: "here", name: data.name });
    else mine?.taken();
  };

  /** Asks once: true when nobody answered in time. */
  const free = (name: string): Promise<boolean> =>
    new Promise((done) => {
      const end = (answer: boolean): void => {
        clearTimeout(timer);
        asking.delete(name);
        done(answer);
      };
      const timer = setTimeout(() => end(true), ANSWER_MS);
      const n = Math.random();
      asking.set(name, { n, taken: () => end(false) });
      bus.postMessage({ t: "who", name, n });
    });

  /** Until the tab that answered says goodbye, or it is time to ask again. */
  const later = (name: string, signal?: AbortSignal): Promise<void> =>
    new Promise((done) => {
      const go = (): void => {
        clearTimeout(timer);
        waiting.get(name)?.delete(go);
        signal?.removeEventListener("abort", go);
        done();
      };
      const timer = setTimeout(go, AGAIN_MS);
      const list = waiting.get(name) ?? new Set<() => void>();
      waiting.set(name, list.add(go));
      signal?.addEventListener("abort", go);
    });

  const keep = async (name: string, run: () => unknown): Promise<unknown> => {
    held.add(name);
    try {
      return await run();
    } finally {
      held.delete(name);
      wake(name);
      bus.postMessage({ t: "gone", name });
    }
  };
  const take = async (
    name: string,
    signal: AbortSignal | undefined,
    run: LockGrantedCallback<unknown>,
  ): Promise<unknown> => {
    while (held.has(name) || asking.has(name) || !(await free(name))) {
      signal?.throwIfAborted();
      await later(name, signal);
      signal?.throwIfAborted();
    }
    signal?.throwIfAborted();
    return keep(name, () => run({ name, mode: "exclusive" }));
  };
  function request(
    name: string,
    a: LockOptions | LockGrantedCallback<unknown>,
    b?: LockGrantedCallback<unknown>,
  ): Promise<unknown> {
    return typeof a === "function" ? take(name, undefined, a) : take(name, a.signal, b!);
  }
  return {
    request: request as LockManager["request"],
    own: (name, hold) => void keep(name, hold),
  };
}
