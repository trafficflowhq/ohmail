import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { folderState, mailboxes, messages, SCREENER_FOLDER } from "@trafficflow/db";
import { dialect } from "@trafficflow/db/dialect";
import { runMigrations } from "@trafficflow/db/admin";
import { makeOwnedDb, type OwnedDb } from "@trafficflow/db/cloud";
import { flightsOf, PG_TEST_URL, realPgAvailable, recordPgWire } from "@trafficflow/db/testing";
import { createLogger } from "@trafficflow/core";
import { WaitingReader } from "@trafficflow/core/adapters/drizzle-repo";
import { bindWorker } from "../src/start/bind.js";
import { createScreenerSampler, compareWaiting, scheduleScreenerSample } from "../src/screener-sample.js";

const wire = recordPgWire();
const accounts = Array.from({ length: 21 }, () => randomUUID());
const fixture = [randomUUID(), "fixture.invalid"].join("@");
const facts = {
  window: { cutoff: 100, baselined: true, allTime: false },
  letter: {
    mailboxId: "fixture",
    folder: SCREENER_FOLDER,
    date: new Date(200).toISOString(),
    unread: false,
    sortAt: undefined,
    arrivedAt: new Date(1).toISOString(),
    unconfirmedHold: false,
  },
  imports: {},
  active: true,
  share: false,
  own: false,
  review: false,
  standing: null,
  heldClaim: false,
};

it("detects a count differing from the same sender list", () => {
  expect(compareWaiting({ count: 2, listed: 1, candidates: [{ listed: true, facts }] })).toEqual({
    countMismatch: 1,
    decisionMismatch: 0,
  });
});

it("checks both a listed retired letter and an omitted active one", () => {
  const old = { ...facts, letter: { ...facts.letter, date: new Date(1).toISOString() } };
  expect(
    compareWaiting({ count: 1, listed: 1, candidates: [{ listed: true, facts: old }] }).decisionMismatch,
  ).toBe(1);
  expect(
    compareWaiting({ count: 0, listed: 0, candidates: [{ listed: false, facts }] }).decisionMismatch,
  ).toBe(1);
});

it("samples a minute after leadership, then every fifteen minutes until stopped", () => {
  vi.useFakeTimers();
  try {
    const tick = vi.fn();
    const cancel = scheduleScreenerSample(tick);
    vi.advanceTimersByTime(59_999);
    expect(tick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(tick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(15 * 60_000 - 1);
    expect(tick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(tick).toHaveBeenCalledTimes(2);
    cancel();
    scheduleScreenerSample(tick)();
    vi.advanceTimersByTime(16 * 60_000);
    expect(tick).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

describe.skipIf(!(await realPgAvailable()))("read-only Screener sample", () => {
  let owned: OwnedDb;
  beforeAll(async () => {
    await runMigrations(PG_TEST_URL);
    owned = makeOwnedDb(PG_TEST_URL);
    for (const accountId of accounts) {
      const [box] = await owned.db
        .insert(mailboxes)
        .values({
          accountId,
          provider: "imap",
          address: [accountId, "fixture.invalid"].join("@"),
        })
        .returning();
      const [letter] = await owned.db
        .insert(messages)
        .values({
          accountId,
          mailboxId: box!.id,
          bodyHash: randomUUID(),
          dedupKey: randomUUID(),
          fromAddress: fixture,
          date: new Date(),
        })
        .returning();
      await owned.db.insert(folderState).values({
        accountId,
        messageId: letter!.id,
        desiredFolder: SCREENER_FOLDER,
        observedFolder: SCREENER_FOLDER,
        lastSetBy: "us",
      });
    }
  }, 90000);
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    for (const accountId of accounts) {
      await owned.db.delete(folderState).where(eq(folderState.accountId, accountId));
      await owned.db.delete(messages).where(eq(messages.accountId, accountId));
      await owned.db.delete(mailboxes).where(eq(mailboxes.accountId, accountId));
    }
    await owned.close();
  });
  it("rotates read-only account bindings within budget and publishes counts alone", async () => {
    const sample = createScreenerSampler(bindWorker(owned.db));
    const logs = (["log", "warn", "error", "info"] as const).map((method) => vi.spyOn(console, method));
    wire.start();
    await sample.run(accounts);
    const flights = flightsOf(wire.read());
    expect(flights.length).toBe(20);
    // One binding, two transaction-local settings, then the same three reads.
    expect(flights.every((f) => f.door === "read" && f.account && f.statements.length === 5)).toBe(true);
    expect(flights.reduce((n, f) => n + 1 + f.statements.length, 0)).toBeLessThanOrEqual(120);
    expect(sample.snapshot()).toEqual({
      sampled: 20,
      countMismatch: 0,
      decisionMismatch: 0,
      at: expect.any(Number),
    });
    const output = JSON.stringify([sample.snapshot(), logs.map((log) => log.mock.calls)]);
    expect([fixture, ...accounts].some((value) => output.includes(value))).toBe(false);
    wire.start();
    await sample.run(accounts);
    const seen = new Set([...flights, ...flightsOf(wire.read())].map((f) => f.account));
    expect(seen.size).toBe(accounts.length);
  });
  it("dates an old letter held for a recent identity claim by its ingest mark", async () => {
    const accountId = accounts[0]!;
    await owned.db
      .update(mailboxes)
      .set({ initialImportCompletedAt: new Date(1) })
      .where(eq(mailboxes.accountId, accountId));
    await owned.db
      .update(messages)
      .set({
        date: new Date(1),
        senderCheck: "impersonation",
        senderCheckBy: "ingest",
      })
      .where(eq(messages.accountId, accountId));
    const sample = createScreenerSampler(bindWorker(owned.db));
    await sample.run([accountId]);
    expect(sample.snapshot()).toMatchObject({ sampled: 1, countMismatch: 0, decisionMismatch: 0 });
  });
  it("sets a local five second timeout and disables JIT before the sample reads", async () => {
    const read = WaitingReader.prototype.sampleWaiting;
    let settings: unknown[] | undefined;
    vi.spyOn(WaitingReader.prototype, "sampleWaiting").mockImplementation(async function (ctx) {
      [settings] = await dialect(ctx.db).exec(
        ctx.db,
        sql`
        select current_setting('statement_timeout') as timeout, current_setting('jit') as jit, current_setting('transaction_read_only') as readonly
      `,
      );
      return read.call(this, ctx);
    });
    const sample = createScreenerSampler(bindWorker(owned.db));
    await sample.run([accounts[0]!]);
    expect(settings).toEqual(["5s", "off", "on"]);
    expect(sample.snapshot()?.sampled).toBe(1);
  });
  it("logs one class and code on failure without the error message or account", async () => {
    const lines: string[] = [];
    const logger = createLogger({ service: "worker", level: "warn", sink: (line) => lines.push(line) });
    const failure = Object.assign(new Error([fixture, ...accounts].join(" ")), { code: "57014" });
    vi.spyOn(WaitingReader.prototype, "sampleWaiting").mockRejectedValue(failure);
    const sample = createScreenerSampler(bindWorker(owned.db), () => false, logger);
    await sample.run(accounts);
    expect(lines).toHaveLength(1);
    expect([fixture, ...accounts].some((value) => lines[0]!.includes(value))).toBe(false);
    expect(JSON.parse(lines[0]!)).toMatchObject({ event: "screener_sample_failed", reason: "Error 57014" });
    expect(sample.snapshot()).toBeUndefined();
  });
  it("refuses writes in the actual pass and never reports a failed sample as zero", async () => {
    let refused = false;
    vi.spyOn(WaitingReader.prototype, "sampleWaiting").mockImplementation(async (ctx) => {
      try {
        await ctx.db.execute(sql`delete from folder_state where false`);
      } catch (err) {
        refused =
          (err as { code?: string }).code === "25006" ||
          (err as { cause?: { code?: string } }).cause?.code === "25006";
        throw err;
      }
      throw new Error("unexpected write");
    });
    const sample = createScreenerSampler(bindWorker(owned.db));
    await sample.run(accounts.slice(0, 1));
    expect(refused).toBe(true);
    expect(sample.snapshot()).toBeUndefined();
  });
  it("does no work while disabled", async () => {
    vi.stubEnv("TF_SCREENER_SAMPLE", "0");
    const sample = createScreenerSampler(bindWorker(owned.db));
    wire.start();
    await sample.run(accounts);
    expect(flightsOf(wire.read())).toHaveLength(0);
    expect(sample.snapshot()).toBeUndefined();
  });
});
