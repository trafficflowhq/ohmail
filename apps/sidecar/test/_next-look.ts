/**
 * THE ENGINE'S REST BETWEEN TWO LOOKS AT A MAILBOX, ended by the test instead of waited out.
 *
 * A quiet mailbox is looked at every 15 s, and less often the longer it stays quiet (up to 2 min).
 * A test that needs the next look asks for it with {@link nextLook}: the poll loop's own timer runs
 * now, and the answer comes when that look is over and the loop has armed its next rest. Nothing
 * else moves: `Date`, every other timer and an unasked rest are real. Imported before the engine
 * starts, by the file that wants it.
 */
import { afterAll, beforeAll } from "vitest";

/** The poll loop's own `setTimeout`, by the frame that called it; what a look sets while it runs stays real. */
const fromTheLoop = (): boolean => /engine-mailbox-loop/.test(new Error().stack?.split("\n")[3] ?? "");
const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
/** The rests under way: each loop's armed timer, when it is due, and what it does then. */
const rests = new Map<unknown, { due: number; end: () => void }>();
let armed: (() => void) | null = null;
let skipped = 0;

/** The time it would be had every ended rest been waited out, in ms: what a distance between looks is read on. */
export const restedNow = (): number => Date.now() + skipped;

beforeAll(() => {
  globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms = 0, ...args: unknown[]) => {
    if (ms === 0 || !fromTheLoop()) return real.set(fn, ms, ...args);
    const timer = real.set(() => { rests.delete(timer); fn(...args); }, ms);
    rests.set(timer, { due: performance.now() + ms, end: () => { fn(...args); } });
    armed?.();
    return timer;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((timer?: NodeJS.Timeout) => { rests.delete(timer); real.clear(timer); }) as typeof clearTimeout;
});
afterAll(() => {
  globalThis.setTimeout = real.set;
  globalThis.clearTimeout = real.clear;
});

/** Until `n` loops rest, or `ms` have passed. */
async function untilResting(n: number, ms: number): Promise<void> {
  if (rests.size >= n) return;
  await new Promise<void>((done) => {
    const late = real.set(done, ms);
    armed = () => { if (rests.size >= n) { real.clear(late); done(); } };
  });
  armed = null;
}

/** How long one look may take before it is called stuck: the longest a server's silence is waited for. */
const LOOK_MS = 60_000;

/**
 * One whole look by every engine of this process that rests, or comes to rest within `withinMs`.
 * Answers how many looked; 0 is an engine that looks no more, or one still busy with something else.
 */
export async function nextLook(withinMs = 15_000): Promise<number> {
  await untilResting(1, withinMs);
  const due = [...rests];
  skipped += Math.max(0, ...due.map(([, rest]) => rest.due - performance.now()));
  for (const [timer, rest] of due) {
    rests.delete(timer);
    real.clear(timer as NodeJS.Timeout);
    rest.end();
  }
  await untilResting(due.length, LOOK_MS);
  return due.length;
}

/** Look after look until `done` answers true; false when it has not within `ms` of real time. */
export async function lookUntil(done: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
  for (const end = performance.now() + ms; ;) {
    if (await done()) return true;
    if (performance.now() >= end) return false;
    if (await nextLook(250) > 0) await new Promise((r) => { real.set(r, 50); });
  }
}
