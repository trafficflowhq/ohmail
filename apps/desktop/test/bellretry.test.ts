/**
 * A refused listen must not stay cached: a later subscriber retries, and once the listen
 * succeeded every live subscriber shares the one callback of its shell.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { onUpdateState, resetUpdateFeedForTests } from "../src/update.js";

interface Shell {
  attempts: () => number;
  allocated: number[];
  succeeded: number[];
  callbacks: Map<number, (payload: unknown) => void>;
  shell: {
    invoke: (command: string, payload?: Record<string, unknown>) => Promise<unknown>;
    transformCallback: (cb: (payload: unknown) => void) => number;
  };
}

const wire = { payload: { version: "2.2.0", closing: true } };

function fakeShell(): Shell {
  resetUpdateFeedForTests();
  const calls: { handler: number; listen: Promise<unknown> }[] = [];
  const succeeded: number[] = [];
  const callbacks = new Map<number, (payload: unknown) => void>();
  const allocated: number[] = [];
  let next = 1;
  const shell = {
    invoke: (command: string, payload?: Record<string, unknown>) => {
      if (command !== "plugin:event|listen") return Promise.resolve(undefined);
      const handler = (payload as { handler: number }).handler;
      const first = calls.length === 0;
      const listen = first ? Promise.reject(new Error("denied")) : Promise.resolve(1);
      calls.push({ handler, listen });
      if (!first) succeeded.push(handler);
      return listen;
    },
    transformCallback: (cb: (payload: unknown) => void) => {
      const id = next++;
      callbacks.set(id, cb);
      allocated.push(id);
      return id;
    },
  };
  vi.stubGlobal("__TAURI_INTERNALS__", shell);
  return { attempts: () => calls.length, allocated, succeeded, callbacks, shell };
}

/** Deliver a report through every handler whose listen the shell accepted. */
function deliver(feed: Shell): void {
  for (const handler of feed.succeeded) feed.callbacks.get(handler)?.(wire);
}

const noop = (): void => {};

afterEach(() => {
  resetUpdateFeedForTests();
  vi.unstubAllGlobals();
});

describe("the update feed after a refused listen", () => {
  it("retries for a later subscriber, keeps the survivors and delivers once each", async () => {
    const feed = fakeShell();
    const heardFirst: boolean[] = [];
    const heardSecond: boolean[] = [];
    const heardThird: boolean[] = [];
    const [first, second] = await Promise.all([
      onUpdateState((report) => heardFirst.push(report.closing)),
      onUpdateState((report) => heardSecond.push(report.closing)),
    ]);
    expect(feed.attempts()).toBe(1);
    second();
    const third = await onUpdateState((report) => heardThird.push(report.closing));
    expect(feed.attempts()).toBe(2);
    deliver(feed);
    expect(heardFirst).toEqual([true]);
    expect(heardThird).toEqual([true]);
    expect(heardSecond).toEqual([]);
    first();
    third();
  });

  it("makes no further attempt once the listen succeeded, with one callback per shell", async () => {
    const feed = fakeShell();
    await Promise.all([onUpdateState(noop), onUpdateState(noop)]);
    await onUpdateState(noop);
    const last = await onUpdateState(noop);
    last();
    expect(feed.attempts()).toBe(2);
    expect(feed.allocated.length).toBe(1);
  });
});