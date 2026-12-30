/**
 * THE CALENDAR'S RUNNER: the bell, the queue and the lane, with the roster and the turn stood in
 * for. A connection is queued once; a turn with more to read goes behind the others; a parked
 * account is never turned; a turn that threw, or found its connection gone, is not asked again
 * every tick.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { silentLogger } from "@trafficflow/core";
import { startCalendarRunner, type CalendarRunner, type CalendarRunnerDeps } from "../src/start/calendar.js";
import { meter, startMeter } from "../src/cost-meter.js";
import type { CalendarSyncOutcome, DueConnection } from "@ohmail/organizer/calendar-sync";

const due = (id: string, accountId = `acct-${id}`): DueConnection => ({ id, accountId, provider: "caldav", status: "active" });
const synced = (more: boolean): CalendarSyncOutcome => ({ kind: "synced", calendars: 1, pages: 1, changed: 0, dropped: 0, more });

let runner: CalendarRunner | null = null;
afterEach(() => { runner?.stop(); runner = null; });

function start(o: Partial<CalendarRunnerDeps> & Pick<CalendarRunnerDeps, "roster" | "turn">): CalendarRunner {
  runner = startCalendarRunner({ lanes: 1, floorMs: 60_000, gapMs: 0, isStopped: () => false, now: () => Date.now(), log: silentLogger, ...o });
  return runner;
}

async function settle(r: CalendarRunner): Promise<void> {
  for (let i = 0; i < 50; i++) {
    await new Promise((res) => setTimeout(res, 5));
    if (r.load().running === 0 && r.load().queued === 0) return;
  }
}

/** Every clock the runner reads: the bell counts its gaps by performance.now, which the default leaves running. */
const stopClocks = () =>
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "setImmediate", "clearImmediate", "Date", "performance"],
  });

describe("the calendar's runner", () => {
  it("reports a hung roster scan and clears it when the scan returns", async () => {
    let now = 1000;
    let finish!: (rows: DueConnection[]) => void;
    const r = start({
      now: () => now,
      roster: () => new Promise((resolve) => { finish = resolve; }),
      turn: async () => synced(false),
    });
    r.ring();
    now += 121_000;
    expect(r.progress()).toMatchObject({ stalled: true, lastSettledAt: null });
    finish([]);
    await settle(r);
    expect(r.progress()).toMatchObject({ stalled: false, lastSettledAt: now });
  });

  it("reports repeated roster failures until a database scan succeeds", async () => {
    let now = 1000;
    let rejectRoster = true;
    const r = start({
      now: () => now, roster: async () => { if (rejectRoster) throw new Error("roster failed"); return []; },
      turn: async () => synced(false),
    });
    r.ring();
    await settle(r);
    now += 121_000;
    r.ring();
    await settle(r);
    expect(r.progress()).toMatchObject({ databaseFault: true, lastSettledAt: null });
    rejectRoster = false;
    r.ring();
    await settle(r);
    expect(r.progress()).toMatchObject({ databaseFault: false, lastSettledAt: now });
  });

  it("keeps reporting a healthy roster during a long calendar turn", async () => {
    let now = 1000;
    const turn = Promise.withResolvers<CalendarSyncOutcome>();
    const started = Promise.withResolvers<void>();
    const r = start({
      now: () => now,
      roster: async () => [due("importing")],
      turn: () => { started.resolve(); return turn.promise; },
    });
    r.ring();
    await started.promise;
    try {
      for (let scan = 0; scan < 4; scan++) {
        now += 31_000;
        r.ring();
        await vi.waitFor(() => expect(r.progress().lastSettledAt).toBe(now));
      }
      expect(r.load().running).toBe(1);
      expect(r.progress()).toMatchObject({ stalled: false, lastSettledAt: now });
    } finally {
      turn.resolve(synced(false));
      await r.settled();
    }
  });

  it("a ring whose wake commits after the read looks once more a moment later, and turns the connection without waiting for the floor", async () => {
    const reads: number[] = [];
    const turned: string[] = [];
    const t0 = Date.now();
    const r = start({
      settleMs: 20,
      // The press rang; its wake commits only after the first read has looked.
      roster: async () => { reads.push(Date.now() - t0); return reads.length === 1 ? [] : [due("woken")]; },
      turn: async (c) => { turned.push(c.id); return synced(false); },
    });
    r.ring();
    await vi.waitFor(() => expect(turned).toEqual(["woken"]), { timeout: 1_000 });
    expect(reads.length).toBe(2);
    // Then the ring is answered: no third look until another ring or the floor.
    await new Promise((res) => setTimeout(res, 100));
    expect(reads.length).toBe(2);
  });

  it("queues a connection once, and a turn with more to read goes behind the others", async () => {
    const turns: string[] = [];
    let aMore = true;
    const r = start({
      roster: async () => [due("a"), due("b"), due("a")],
      turn: async (c) => {
        turns.push(c.id);
        if (c.id === "a" && aMore) { aMore = false; return synced(true); }
        return synced(false);
      },
    });
    r.ring();
    await settle(r);
    expect(turns).toEqual(["a", "b", "a"]);
  });

  it("never turns a parked account's connection, and parks it for later", async () => {
    const turns: string[] = [];
    const parked: string[] = [];
    const r = start({
      roster: async () => [due("a", "acct-parked"), due("b")],
      turn: async (c) => { turns.push(c.id); return synced(false); },
      parked: async (ids) => new Set(ids.filter((id) => id === "acct-parked")),
      park: async (c) => { parked.push(c.id); },
    });
    r.ring();
    await settle(r);
    expect({ turns, parked }).toEqual({ turns: ["b"], parked: ["a"] });
  });

  it("does not ask again at the next tick a connection whose turn threw or found it gone", async () => {
    const turns: string[] = [];
    const r = start({
      roster: async () => [due("broken"), due("gone")],
      turn: async (c) => {
        turns.push(c.id);
        if (c.id === "broken") throw new Error("the store is away");
        return { kind: "gone" };
      },
    });
    r.ring();
    await settle(r);
    r.ring();
    await settle(r);
    expect(turns).toEqual(["broken", "gone"]);
  });

  it("tells the roster which connections cannot run now, and has a thrown turn's word written", async () => {
    const passedOver: string[][] = [];
    const failed: string[] = [];
    const r = start({
      roster: async (_now, except) => {
        passedOver.push([...(except ?? [])].sort());
        return [due("broken"), due("gone")];
      },
      turn: async (c) => {
        if (c.id === "broken") throw new Error("the store is away");
        return { kind: "gone" };
      },
      failed: async (c) => { failed.push(c.id); return null; },
    });
    r.ring();
    await settle(r);
    r.ring();
    await settle(r);
    expect({ passedOver, failed }).toEqual({ passedOver: [[], ["broken", "gone"]], failed: ["broken"] });
  });

  it("ends a turn whose call never returns at the turn's own bound, and the next connection is read", async () => {
    const turns: string[] = [];
    const reasons: string[] = [];
    const r = start({
      roster: async () => [due("hangs"), due("next")],
      turnHardMs: 30,
      turn: (c, signal) => {
        turns.push(c.id);
        if (c.id !== "hangs") return Promise.resolve(synced(false));
        return new Promise((res) => {
          signal.addEventListener("abort", () => {
            reasons.push((signal.reason as { name?: string } | undefined)?.name ?? "");
            res({ kind: "backed_off", word: "timeout", untilMs: Date.now() + 60_000 });
          }, { once: true });
        });
      },
    });
    r.ring();
    await settle(r);
    expect({ turns, reasons }).toEqual({ turns: ["hangs", "next"], reasons: ["CalendarTurnOverdue"] });
  });

  it("a turn with more to read that ran long waits as long before it queues again", async () => {
    let now = 1_000_000;
    let turns = 0;
    const r = start({
      now: () => now,
      turnMs: 10_000,
      roster: async () => [due("slow")],
      turn: async () => {
        turns += 1;
        if (turns > 1) return synced(false);
        // One slow host: this turn held the lane for half a minute and has more to read.
        now += 30_000;
        return synced(true);
      },
    });
    r.ring();
    await settle(r);
    expect(turns).toBe(1);
    r.ring();
    await settle(r);
    expect(turns).toBe(1);
    now += 30_001;
    r.ring();
    await settle(r);
    expect(turns).toBe(2);
  });

  it("stopped, it starts nothing and its turns end", async () => {
    let signalled = false;
    const r = start({
      roster: async () => [due("slow")],
      turn: (_c, signal) => new Promise((res) => { signal.addEventListener("abort", () => { signalled = true; res({ kind: "halted" }); }); }),
    });
    r.ring();
    for (let i = 0; i < 50 && r.load().running === 0; i++) await new Promise((res) => setTimeout(res, 5));
    r.stop();
    await r.settled();
    expect({ signalled, load: r.load() }).toEqual({ signalled: true, load: { running: 0, queued: 0 } });
  });
});
describe("protected calendar saves", () => {
  afterEach(() => vi.useRealTimers());
  /**
   * The change log's ring and the store's answer to "who owes a write". A press is a write owed to its connection
   * and a ring of its account; `rings` is a ring alone, as a mail's arrival or a read's own stored page makes one.
   */
  function signals() {
    const listeners = new Set<(id: string, n: bigint) => void>();
    const pressed = new Map<string, number>();
    const probes: string[][] = [];
    return {
      probes,
      subscribeAll(fn: (id: string, n: bigint) => void) {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
      press(c: DueConnection) {
        pressed.set(c.id, (pressed.get(c.id) ?? 0) + 1);
        for (const fn of listeners) fn(c.accountId, 1n);
      },
      rings(c: DueConnection) {
        for (const fn of listeners) fn(c.accountId, 1n);
      },
      /** The provider took the connection's writes. */
      taken(c: DueConnection) {
        pressed.delete(c.id);
      },
      owed: async (_accountId: string, ids: readonly string[]) => {
        probes.push([...ids]);
        return new Map(ids.filter((id) => pressed.has(id)).map((id) => [id, `1:${pressed.get(id)}`]));
      },
    };
  }
  const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const saved = (writesOwedAt: number | null = null): CalendarSyncOutcome => ({
    kind: "synced",
    calendars: 0,
    pages: 0,
    changed: 0,
    dropped: 0,
    more: true,
    writesOwedAt,
  });

  it.each([10_000, 90_000])("starts a save beside %i ms imports", async (ms) => {
    stopClocks();
    const source = signals(),
      idle = due("idle");
    const rows = Array.from({ length: 25 }, (_, i) => due(String(i)));
    const calls: number[] = [];
    const r = start({
      source,
      owed: source.owed,
      saveLanes: 1,
      readLanes: 1,
      settleMs: 100,
      gapMs: 1000,
      roster: async () => rows.splice(0),
      turn: async (c, _, mode) => {
        if (mode === "save") {
          calls.push(Date.now());
          return saved();
        }
        await delay(ms);
        return synced(false);
      },
    });
    r.ring();
    await vi.advanceTimersByTimeAsync(1100);
    rows.push(idle);
    const at = Date.now();
    source.press(idle);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls.map((t) => t - at)).toEqual([100]);
    expect(r.load()).toMatchObject({ saveRunning: 0, saveQueued: 0, queued: 25 });
  });

  it("asks the running reader once and promotes a queued account", async () => {
    stopClocks();
    const source = signals(),
      reading = due("busy"),
      waiting = due("waiting");
    const rows = [reading, waiting];
    const calls: string[] = [];
    let page = 0;
    const r = start({
      source,
      owed: source.owed,
      saveLanes: 1,
      readLanes: 1,
      roster: async () => rows.splice(0),
      turn: async (c, _, mode, yieldAsked) => {
        if (mode === "save") {
          calls.push(c.id + " " + (Date.now() - at));
          return saved();
        }
        while (c === reading && page < 6) {
          await delay(500);
          page++;
          if (yieldAsked()) return synced(true);
        }
        return synced(false);
      },
    });
    const at = Date.now();
    r.ring();
    await vi.advanceTimersByTimeAsync(50);
    source.press(waiting);
    source.press(reading);
    await vi.advanceTimersByTimeAsync(3100);
    expect(calls).toEqual(["waiting 50", "busy 500"]);
    expect(page).toBe(6);
  });

  it("shares read lanes across accounts before doubling up", async () => {
    stopClocks();
    const calls: string[] = [];
    const r = start({
      readLanes: 2,
      saveLanes: 1,
      roster: async () => [due("first", "same"), due("second", "same"), due("other")],
      turn: async (c) => {
        calls.push(c.id);
        await delay(1000);
        return synced(false);
      },
    });
    r.ring();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["first", "other"]);
  });

  it("rotates two hundred writes behind nine small saves", async () => {
    stopClocks();
    const source = signals(),
      rows = Array.from({ length: 10 }, (_, i) => due(String(i)));
    const began = Date.now(),
      starts: number[] = [],
      sent: number[] = [];
    const presses = Array.from({ length: 200 }, (_, i) => i);
    const pending = [...presses];
    const lag: number[] = [];
    start({
      source,
      owed: source.owed,
      saveLanes: 1,
      readLanes: 1,
      saveTurnMs: 5000,
      settleMs: 100,
      roster: async () => rows.splice(0),
      turn: async (c, _, mode, _yieldAsked, turnMs) => {
        if (mode !== "save") return synced(false);
        if (c.id !== "0") {
          starts.push(Date.now() - began);
          await delay(100);
          return saved();
        }
        const deadline = Date.now() + turnMs;
        while (pending.length && Date.now() < deadline) {
          sent.push(pending.shift()!);
          lag.push(Date.now() - began);
          await delay(100);
        }
        return saved(pending.length ? Date.now() : null);
      },
    });
    rows.forEach(source.press);
    await vi.advanceTimersByTimeAsync(22000);
    expect(starts).toEqual(Array.from({ length: 9 }, (_, i) => 5100 + i * 100));
    expect(sent).toHaveLength(200);
    expect(sent).toEqual(presses);
    expect(Math.max(...lag)).toBe(20_900);
  });

  it("pauses one provider and resumes with its save first", async () => {
    stopClocks();
    const source = signals(),
      calls: string[] = [];
    const google = (id: string) => ({ ...due(id), provider: "google" });
    const rows = ["one", "two", "three", "read"].map(google);
    const r = start({
      source,
      owed: source.owed,
      saveLanes: 1,
      roster: async () => rows.splice(0),
      turn: async (c, _, mode) => {
        calls.push(c.id + " " + mode);
        if (calls.length <= 3) return { kind: "backed_off", word: "throttled", untilMs: Date.now() + 120000 };
        return mode === "save" ? saved() : synced(false);
      },
    });
    r.ring();
    await vi.advanceTimersByTimeAsync(0);
    const g = google("save"),
      dav = due("other");
    rows.push(g, dav);
    source.press(g);
    source.press(dav);
    await vi.advanceTimersByTimeAsync(999);
    expect(calls.slice(3)).toEqual(["other save", "other read"]);
    await vi.advanceTimersByTimeAsync(119000);
    expect(calls).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.slice(5)).toEqual(["save save", "read read", "save read"]);
  });

  it("asks a connection again as soon as its row says so where a refused sign-in made it wait", async () => {
    stopClocks();
    const source = signals(),
      calls: string[] = [];
    const [repaired, throttled] = [due("repaired"), due("throttled")];
    const rows = [repaired, throttled];
    const r = start({
      source,
      owed: source.owed,
      saveLanes: 1,
      roster: async () => rows.splice(0),
      turn: async (c, _, mode) => {
        calls.push(`${c.id} ${mode}`);
        if (calls.length > 2) return synced(false);
        const untilMs = Date.now() + 3_600_000;
        return c.id === "repaired"
          ? { kind: "backed_off", word: "unavailable", untilMs, wakes: true }
          : { kind: "backed_off", word: "unavailable", untilMs };
      },
    });
    r.ring();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual(["repaired read", "throttled read"]);
    // The password was typed anew: the row is due, and only the wait it does not hold itself still counts.
    rows.push(repaired, throttled);
    r.ring();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls.slice(2)).toEqual(["repaired read"]);
  });

  it.each([1, 25, 100, 300])(
    "finishes the same reads while taking twenty saves per minute across %i connections",
    async (count) => {
      stopClocks();
      async function run(saveLanes: number) {
        const source = signals(),
          began = Date.now();
        const rows = new Map<string, DueConnection>(),
          pending = new Map<string, number>(),
          active = new Set<string>();
        const lag: number[] = [];
        let reads = 0,
          ended = 0,
          overlaps = 0,
          saves = 0;
        const r = start({
          source,
          owed: source.owed,
          saveLanes,
          settleMs: 100,
          gapMs: 1000,
          roster: async () => {
            const due = [...rows.values()];
            rows.clear();
            return due;
          },
          turn: async (c, _, mode, yieldAsked) => {
            if (active.has(c.id)) overlaps++;
            active.add(c.id);
            try {
              const at = pending.get(c.id);
              if (at !== undefined) {
                if (mode === "save") saves++;
                lag.push(Date.now() - at);
                pending.delete(c.id);
              }
              if (mode === "save") return saved();
              await delay(1000);
              reads++;
              ended = Date.now() - began;
              return synced(yieldAsked?.() === true && pending.has(c.id));
            } finally {
              active.delete(c.id);
            }
          },
        });
        for (let i = 0; i < 600; i++) {
          const c = due(String(i % count));
          rows.set(c.id, c);
          if (i % 3 === 0) {
            pending.set(c.id, Date.now());
            source.press(c);
          } else r.ring();
          await vi.advanceTimersByTimeAsync(1000);
        }
        await vi.advanceTimersByTimeAsync(60000);
        r.stop();
        expect(overlaps).toBe(0);
        return { reads, ended, saves, lag: lag.sort((a, b) => a - b) };
      }
      const before = await run(0),
        after = await run(1);
      expect(after.saves).toBe(200);
      expect(after.lag.length).toBe(200);
      expect(after.lag[189]).toBeLessThan(1000);
      expect(after.lag.at(-1)).toBeLessThan(360000);
      expect(after.reads).toBe(600);
      expect(after.ended).toBeLessThanOrEqual(before.ended * 1.1);
      console.info({
        count,
        before: before.ended,
        after: after.ended,
        p95: after.lag[189],
        max: after.lag.at(-1),
      });
    },
    30000,
  );

  /** An import of 5,000 events: a hundred pages of fifty, half a second a page, eight pages a turn, and what a turn costs to open. */
  async function importOf(source: ReturnType<typeof signals>, ringEvery: number | null) {
    const c = due("importing");
    const rows = [c];
    const info = vi.fn();
    const began = Date.now();
    let pages = 0,
      finished = 0,
      saves = 0;
    const r = start({
      source,
      owed: source.owed,
      saveLanes: 1,
      readLanes: 1,
      settleMs: 100,
      gapMs: 1000,
      log: { ...silentLogger, info },
      roster: async () => rows.splice(0),
      turn: async (_c, _signal, mode, yieldAsked) => {
        await delay(200);
        if (mode === "save") {
          saves++;
          return saved();
        }
        for (let n = 0; n < 8 && pages < 100; n++) {
          await delay(500);
          pages++;
          // Every stored page rings the account's change log, as the read's own commit does.
          source.rings(c);
          if (yieldAsked()) return synced(true);
        }
        if (pages < 100) return synced(true);
        finished = Date.now() - began;
        return synced(false);
      },
    });
    r.ring();
    const beside = ringEvery === null ? null : setInterval(() => source.rings(c), ringEvery);
    await vi.advanceTimersByTimeAsync(180_000);
    if (beside) clearInterval(beside);
    r.stop();
    const lanes = info.mock.calls.filter(([event]) => event === "calendar_lane").map(([, fields]) => fields as { turns?: number; lane: string });
    return { finished, pages, saves, lanes };
  }

  it("an import with mail arriving beside it is not asked to step aside: it ends within a tenth of the import alone", async () => {
    stopClocks();
    const alone = await importOf(signals(), null);
    const beside = await importOf(signals(), 50);
    expect(alone.pages).toBe(100);
    expect(beside.pages).toBe(100);
    expect(alone.finished).toBeGreaterThan(50_000);
    expect(beside.finished).toBeLessThanOrEqual(alone.finished * 1.1);
    // Nothing was owed: no save turn ran, and the read kept its turns of eight pages.
    expect(beside.saves).toBe(0);
    expect(beside.lanes.filter((l) => l.lane === "read")).toHaveLength(13);
    // The loop detector: each turn's line counts the connection's turns in its minute.
    expect(Math.max(...beside.lanes.map((l) => l.turns ?? Infinity))).toBeLessThanOrEqual(16);
    console.info({ alone: alone.finished, beside: beside.finished, turns: Math.max(...beside.lanes.map((l) => l.turns ?? 0)) });
  });

  it("a write that stays owed asks its read to step aside once, not at every ring", async () => {
    stopClocks();
    const source = signals();
    // A write its provider's drain cannot take stays owed through every save turn.
    source.press(due("importing"));
    const stuck = await importOf(source, 50);
    expect(stuck.pages).toBe(100);
    expect(stuck.saves).toBe(1);
    expect(Math.max(...stuck.lanes.map((l) => l.turns ?? Infinity))).toBeLessThanOrEqual(16);
  });

  it("a read that stepped aside for a save goes back to its place in the queue", async () => {
    stopClocks();
    const source = signals();
    const [first, second, third, fourth] = ["first", "second", "third", "fourth"].map((id) => due(id));
    const rows = [first!, second!, third!, fourth!];
    const calls: string[] = [];
    start({
      source,
      owed: source.owed,
      saveLanes: 1,
      readLanes: 1,
      roster: async () => rows.splice(0),
      turn: async (c, _signal, mode) => {
        calls.push(`${c.id} ${mode}`);
        if (mode === "save") {
          source.taken(c);
          return saved();
        }
        await delay(1000);
        return synced(false);
      },
    });
    source.rings(first!);
    await vi.advanceTimersByTimeAsync(50);
    // The third in line is pressed while the first is read: its save runs beside, and it is read third all the same.
    source.press(third!);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toEqual(["first read", "third save", "second read", "third read", "fourth read"]);
  });

  it("with the cost meter on, a read turn and a save turn are counted as the calendar's turns and a ring's question to the store as its bell", async () => {
    stopClocks();
    const stop = startMeter(true, 0);
    try {
      const source = signals();
      const [first, second, third, fourth] = ["first", "second", "third", "fourth"].map((id) => due(id));
      const rows = [first!, second!, third!, fourth!];
      const calls: string[] = [];
      // What a statement of the store is to the meter: its class, counted under the reason of whoever runs it.
      const statement = (kind: "select" | "insert" | "update") => meter()!.statement(kind);
      start({
        source,
        owed: async (accountId, ids) => {
          await delay(1);
          statement("select");
          return source.owed(accountId, ids);
        },
        saveLanes: 1,
        readLanes: 1,
        roster: async () => rows.splice(0),
        turn: async (c, _signal, mode) => {
          calls.push(`${c.id} ${mode}`);
          if (mode === "save") {
            await delay(5);
            statement("update");
            source.taken(c);
            return saved();
          }
          await delay(1000);
          statement("insert");
          return synced(false);
        },
      });
      // The first read is started by the scan a ring began, the next ones by the turn that ended before them; the
      // save by the scan of the press. Each is a turn, whoever started it, and each scan asks the store one question.
      source.rings(first!);
      await vi.advanceTimersByTimeAsync(50);
      source.press(third!);
      await vi.advanceTimersByTimeAsync(10_000);
      // The meter moves no turn: the order is the one the case above holds with the meter off.
      expect(calls).toEqual(["first read", "third save", "second read", "third read", "fourth read"]);
      expect(source.probes).toEqual([["first"], ["third"]]);
      expect(meter()!.window().reasons).toEqual({
        "calendar.bell": { select: 2 },
        "calendar.turn": { insert: 4, update: 1 },
      });
    } finally {
      stop();
    }
  });

  it("asks who owes a write once for a ring, for the account's connections it holds, and takes an unread answer as nobody", async () => {
    stopClocks();
    const source = signals();
    const mine = due("mine", "shared"),
      other = due("other");
    const rows = [mine, other];
    const modes: string[] = [];
    let fail = false;
    start({
      source,
      owed: async (accountId, ids) => {
        if (fail) throw new Error("no answer");
        return source.owed(accountId, ids);
      },
      saveLanes: 1,
      readLanes: 2,
      roster: async () => rows.splice(0),
      turn: async (c, _signal, mode, yieldAsked) => {
        modes.push(`${c.id} ${mode}`);
        for (let n = 0; n < 4 && mode === "read"; n++) {
          await delay(500);
          if (yieldAsked()) return synced(true);
        }
        return mode === "save" ? saved() : synced(false);
      },
    });
    source.rings(other);
    await vi.advanceTimersByTimeAsync(50);
    expect(source.probes).toEqual([["other"]]);
    source.rings(mine);
    await vi.advanceTimersByTimeAsync(50);
    // Only the rung account's connections are asked about, and a ring with nothing owed starts nothing.
    expect(source.probes).toEqual([["other"], ["mine"]]);
    expect(modes).toEqual(["mine read", "other read"]);
    fail = true;
    source.press(mine);
    await vi.advanceTimersByTimeAsync(5000);
    expect(modes).toEqual(["mine read", "other read"]);
  });

  it("a ring that looks twice asks the store once about a connection it holds", async () => {
    stopClocks();
    const source = signals();
    const c = due("importing");
    const rows = [c];
    const modes: string[] = [];
    start({
      source,
      owed: source.owed,
      saveLanes: 1,
      readLanes: 1,
      settleMs: 100,
      roster: async () => rows.splice(0),
      turn: async (_c, _signal, mode) => {
        modes.push(mode);
        if (mode === "read") await delay(60_000);
        return mode === "save" ? saved() : synced(false);
      },
    });
    // The first look finds the connection due and asks; the second, 100 ms later, finds it reading and does not ask again.
    source.rings(c);
    await vi.advanceTimersByTimeAsync(150);
    expect(source.probes).toEqual([["importing"]]);
    await vi.advanceTimersByTimeAsync(850);
    expect(source.probes).toEqual([["importing"]]);
    // Every later ring beside the running read: one question for its two looks.
    for (let ring = 2; ring <= 4; ring++) {
      source.rings(c);
      await vi.advanceTimersByTimeAsync(1000);
      expect(source.probes).toHaveLength(ring);
    }
    expect(modes).toEqual(["read"]);
  });

  it("a ring's second look asks only about what the first could not: a wake that landed late, another connection, a ring between the two", async () => {
    stopClocks();
    const source = signals();
    const reading = due("reading", "household"),
      late = due("late", "household"),
      alone = due("alone");
    let rows = [reading];
    const modes: string[] = [];
    start({
      source,
      owed: source.owed,
      saveLanes: 1,
      readLanes: 1,
      settleMs: 100,
      roster: async () => rows.splice(0),
      turn: async (c, _signal, mode, yieldAsked) => {
        modes.push(`${c.id} ${mode}`);
        if (mode === "save") {
          source.taken(c);
          return saved();
        }
        for (let n = 0; n < 600; n++) {
          await delay(100);
          if (yieldAsked()) return synced(true);
        }
        return synced(false);
      },
    });
    source.rings(reading);
    await vi.advanceTimersByTimeAsync(1000);
    source.probes.length = 0;
    // A press on the account's other connection: its wake commits only after the first look.
    source.press(late);
    await vi.advanceTimersByTimeAsync(150);
    expect(source.probes).toEqual([["reading"]]);
    rows = [late];
    await vi.advanceTimersByTimeAsync(100);
    // The second look asks about the connection the first did not see, and not again about the one it did.
    expect(source.probes).toEqual([["reading"], ["late"]]);
    expect(modes).toEqual(["reading read", "late save"]);
    await vi.advanceTimersByTimeAsync(1000);
    source.probes.length = 0;
    // A ring with nothing owed, and a press of the same account between its two looks: the press is asked about.
    source.rings(reading);
    await vi.advanceTimersByTimeAsync(150);
    expect(source.probes).toEqual([["reading", "late"]]);
    source.press(reading);
    await vi.advanceTimersByTimeAsync(200);
    expect(source.probes).toEqual([["reading", "late"], ["reading", "late"]]);
    // The read stepped aside for its save; the lane it left reads the other connection meanwhile.
    expect(modes).toEqual(["reading read", "late save", "reading save", "late read"]);
    await vi.advanceTimersByTimeAsync(1000);
    source.probes.length = 0;
    // An account rung only between the two looks is asked about at the second, and the others are not asked again.
    rows = [alone];
    source.rings(reading);
    await vi.advanceTimersByTimeAsync(150);
    expect(source.probes).toEqual([["late", "reading"]]);
    source.press(alone);
    await vi.advanceTimersByTimeAsync(200);
    expect(source.probes).toEqual([["late", "reading"], ["alone"]]);
    expect(modes).toEqual(["reading read", "late save", "reading save", "late read", "alone save"]);
  });

  it("a question the store did not answer is asked again at the ring's second look", async () => {
    stopClocks();
    const source = signals();
    const c = due("importing");
    const rows = [c];
    const modes: string[] = [];
    let unread = 0;
    start({
      source,
      owed: async (accountId, ids) => {
        if (unread-- > 0) throw new Error("no answer");
        return source.owed(accountId, ids);
      },
      saveLanes: 1,
      readLanes: 1,
      settleMs: 100,
      roster: async () => rows.splice(0),
      turn: async (c2, _signal, mode, yieldAsked) => {
        modes.push(mode);
        if (mode === "save") {
          source.taken(c2);
          return saved();
        }
        for (let n = 0; n < 600; n++) {
          await delay(100);
          if (yieldAsked()) return synced(true);
        }
        return synced(false);
      },
    });
    source.rings(c);
    await vi.advanceTimersByTimeAsync(1000);
    unread = 1;
    source.press(c);
    await vi.advanceTimersByTimeAsync(1000);
    expect(modes).toEqual(["read", "save", "read"]);
  });

  /** One slow connection whose row stays due: a read of twenty seconds with more to read, past the ten a turn is given. */
  function slowReader(source: ReturnType<typeof signals>) {
    const c = due("slow");
    const calls: string[] = [];
    const began = Date.now();
    const r = start({
      source,
      owed: source.owed,
      saveLanes: 1,
      readLanes: 1,
      settleMs: 100,
      turnMs: 10_000,
      roster: async (_now, except) => (except.includes(c.id) ? [] : [c]),
      turn: async (_c, _signal, mode) => {
        calls.push(`${mode} ${Date.now() - began}`);
        if (mode === "save") {
          await delay(200);
          source.taken(c);
          return saved();
        }
        await delay(20_000);
        return synced(true);
      },
    });
    return { c, calls, r };
  }

  it("a save never waits behind the rest of a read that ran long, and the read still rests", async () => {
    stopClocks();
    const source = signals();
    const { c, calls, r } = slowReader(source);
    r.ring();
    // Read from 100 to 20,100: it rests as long, until 40,100.
    await vi.advanceTimersByTimeAsync(21_000);
    source.press(c);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(calls).toEqual(["read 100", "save 21100"]);
    // The save turn did not end the read's rest, and started no read of its own.
    await vi.advanceTimersByTimeAsync(16_000);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2_000);
    r.ring();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toEqual(["read 100", "save 21100", "read 41100"]);
  });

  it("a read that ran long rests as long though it steps aside for a save at its end", async () => {
    stopClocks();
    const source = signals();
    const { c, calls, r } = slowReader(source);
    r.ring();
    await vi.advanceTimersByTimeAsync(5_000);
    // Pressed while the long read runs: the save is the first thing after it, and the next read waits out the rest.
    source.press(c);
    await vi.advanceTimersByTimeAsync(34_000);
    expect(calls).toEqual(["read 100", "save 20100"]);
    await vi.advanceTimersByTimeAsync(2_000);
    r.ring();
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toEqual(["read 100", "save 20100", "read 41100"]);
  });

  it("three throttled connections of one account wait themselves and do not pause their provider", async () => {
    stopClocks();
    const source = signals(),
      calls: string[] = [];
    const google = (id: string, accountId?: string) => ({ ...due(id, accountId), provider: "google" });
    const rows = ["one", "two", "three"].map((id) => google(id, "crowded"));
    const r = start({
      source,
      owed: source.owed,
      saveLanes: 1,
      roster: async () => rows.splice(0),
      turn: async (c, _, mode) => {
        calls.push(c.id + " " + mode);
        if (c.id !== "other" && c.id !== "late") return { kind: "backed_off", word: "throttled", untilMs: Date.now() + 120000 };
        return mode === "save" ? saved() : synced(false);
      },
    });
    r.ring();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(3);
    // Another account at the same provider is served at once: one account's answers are no word on the provider.
    const other = google("other");
    rows.push(other);
    source.press(other);
    await vi.advanceTimersByTimeAsync(999);
    expect(calls.slice(3)).toEqual(["other save", "other read"]);
    // A second and a third account answered so inside the minute: now it is the provider's word, and it is paused.
    const [second, third, late] = [google("second"), google("third"), google("late")];
    rows.push(second!, third!);
    r.ring();
    await vi.advanceTimersByTimeAsync(0);
    rows.push(late!);
    source.press(late!);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(calls.slice(5)).toEqual(["second read", "third read"]);
  });

  it("counts shadow routes without starting a save", async () => {
    stopClocks();
    const source = signals(),
      info = vi.fn(),
      c = due("shadow");
    const modes: string[] = [];
    start({
      source,
      owed: source.owed,
      shadow: true,
      log: { ...silentLogger, info },
      roster: async () => [c],
      turn: async (_, __, mode) => {
        modes.push(mode);
        return synced(false);
      },
    });
    source.press(c);
    await vi.advanceTimersByTimeAsync(0);
    expect(modes).toEqual(["read"]);
    expect(info).toHaveBeenCalledWith("calendar_lane_shadow", {
      save: 1,
      read: 0,
      yields: 0,
      kind: "caldav",
    });
  });
});

it("a later roster routes a retry when due and a ring that missed its wake still gets a save", async () => {
  stopClocks();
  try {
    const listeners = new Set<(id: string, n: bigint) => void>();
    const c = due("late"),
      calls: string[] = [];
    let scans = 0;
    const r = start({
      saveLanes: 1,
      settleMs: 100,
      // The press this ring stands for is a write owed to the connection.
      owed: async (_accountId, ids) => new Map(ids.map((id) => [id, "1:press"])),
      source: {
        subscribeAll(fn) {
          listeners.add(fn);
          return () => {
            listeners.delete(fn);
          };
        },
      },
      roster: async () => (++scans === 1 ? [] : [c]),
      turn: async (_, __, mode) => {
        calls.push(mode);
        return {
          kind: "synced",
          pages: 0,
          calendars: 0,
          changed: 0,
          dropped: 0,
          more: mode === "save",
          writesOwedAt: calls.length < 3 ? Date.now() + 5000 : null,
        };
      },
    });
    for (const fn of listeners) fn(c.accountId, 1n);
    await vi.advanceTimersByTimeAsync(5500);
    r.ring();
    await vi.advanceTimersByTimeAsync(100);
    expect(calls).toEqual(["save", "read", "save", "read"]);
  } finally {
    vi.useRealTimers();
  }
});
