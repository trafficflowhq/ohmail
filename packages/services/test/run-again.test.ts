import { describe, it, expect, vi, afterEach } from "vitest";
import { RUN_AGAIN_WAITS_MS, runAgain } from "../src/run-again.js";

/**
 * THE RE-RUN'S OWN CONTRACT, without a database: an error that is not Postgres' ask is thrown at
 * once after a single try; the ask is honoured when the code sits on `cause`; the waits are the
 * ones named, and the last try's error is the one thrown when they are all spent; the value of the
 * try that stood is returned. The database cases live in `decision-runs-again.pg.test.ts`.
 */

const codeOf = (e: unknown): string => {
  const x = e as { code?: unknown; cause?: { code?: unknown } } | null;
  return String(x?.code ?? x?.cause?.code ?? x?.message ?? e);
};
type Settled<T> = { ok: true; v: T } | { ok: false; e: unknown };
const settled = <T>(p: Promise<T>): Promise<Settled<T>> =>
  p.then((v) => ({ ok: true as const, v }), (e: unknown) => ({ ok: false as const, e }));

type WarnLine = { event: string; attempt: number };
const warnLog = (lines: WarnLine[]) => ({
  warn(event: string, fields?: Record<string, unknown>): void {
    lines.push({ event, attempt: Number(fields?.attempt) });
  },
});

describe("runAgain", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("an error that is not Postgres' ask is thrown as it is, after a single try", async () => {
    vi.useFakeTimers();
    const lines: WarnLine[] = [];
    let tries = 0;
    const gone = Object.assign(new Error("the connection is gone"), { code: "08006" });
    const out = await settled(runAgain(warnLog(lines), "test_never_retried", { accountId: "acct" }, async () => {
      tries += 1;
      throw gone;
    }));
    expect(out.ok).toBe(false);
    expect(out.ok ? null : out.e, "the very error is thrown as it is").toBe(gone);
    expect(tries, "tried once, never waited").toBe(1);
    expect(lines).toEqual([]);
  });

  it("the code is found on the cause too: the wrapped victim is run again", async () => {
    vi.useFakeTimers();
    const lines: WarnLine[] = [];
    let tries = 0;
    const wrapped = new Error("the transaction died", {
      cause: Object.assign(new Error("victim"), { code: "40001" }),
    });
    const done = settled(runAgain(warnLog(lines), "test_cause_retried", { accountId: "acct" }, async () => {
      tries += 1;
      if (tries === 1) throw wrapped;
      return "the value that stood";
    }));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(RUN_AGAIN_WAITS_MS[0]!);
    const out = await done;
    expect(out.ok && out.v).toBe("the value that stood");
    expect(tries).toBe(2);
    expect(lines).toEqual([{ event: "test_cause_retried", attempt: 1 }]);
  });

  it("the waits are the ones named, and when every try is killed the last error is the one thrown", async () => {
    expect(RUN_AGAIN_WAITS_MS, "the waits named here are the ones the code keeps").toEqual([50, 200, 800]);
    vi.useFakeTimers();
    const lines: WarnLine[] = [];
    let tries = 0;
    const done = settled(runAgain(warnLog(lines), "test_spent", { accountId: "acct" }, async () => {
      tries += 1;
      throw Object.assign(new Error("the victim again"), { code: "40001" });
    }));
    await vi.advanceTimersByTimeAsync(0);
    expect(tries, "the first try ran at once").toBe(1);
    for (const [i, wait] of RUN_AGAIN_WAITS_MS.entries()) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(tries, "one millisecond before the wait is up, no further try").toBe(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(tries, "the wait is exactly the one named").toBe(i + 2);
    }
    const out = await done;
    expect(out.ok).toBe(false);
    expect(codeOf(out.ok ? null : out.e), "the last try's error is thrown").toBe("40001");
    expect(tries, "the waits' length plus one").toBe(RUN_AGAIN_WAITS_MS.length + 1);
    expect(lines.map((l) => l.attempt)).toEqual([1, 2, 3]);
    expect(lines.map((l) => l.event)).toEqual(["test_spent", "test_spent", "test_spent"]);
  });

  it("the value of the try that stood is returned", async () => {
    vi.useFakeTimers();
    const lines: WarnLine[] = [];
    let tries = 0;
    const stood = { seq: 7 };
    const done = settled(runAgain(warnLog(lines), "test_stood", { accountId: "acct" }, async () => {
      tries += 1;
      if (tries < 3) throw Object.assign(new Error("victim"), { code: "40001" });
      return stood;
    }));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(RUN_AGAIN_WAITS_MS[0]!);
    await vi.advanceTimersByTimeAsync(RUN_AGAIN_WAITS_MS[1]!);
    const out = await done;
    expect(out.ok ? out.v : null, "the very value, not a copy").toBe(stood);
    expect(tries).toBe(3);
    expect(lines.map((l) => l.attempt)).toEqual([1, 2]);
  });
});