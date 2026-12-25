import { describe, it, expect } from "vitest";
import { WORKER_NET_TIMEOUTS } from "@trafficflow/core/adapters/imap";
import { DEFAULT_ALERT_THRESHOLDS, makePlatformSignalPort, SSE_DISABLED_REFUSAL } from "@trafficflow/db/cloud";
import {
  ATTACH_DEADLINE_MS, DEFAULT_ATTACH_CONCURRENCY, DEFAULT_SYNC_BLOCK_GRACE_MS, MAX_ATTACH_CONCURRENCY,
  DEFAULT_LOCK_HEARTBEAT_MS, DEFAULT_STANDBY_RETRY_MS, LOCK_UNPROVEN_HEARTBEATS,
  MAX_LOCK_HEARTBEAT_MS, MIN_LOCK_HEARTBEAT_MS, MAX_STANDBY_RETRY_MS,
  HEAVY_TURN_MS, SHARED_ACCOUNT_TURN_MS, TURN_START_MESSAGES, TURN_MIN_MESSAGES, TURN_MAX_MESSAGES,
  WorkerConfigError, loadConfig, resolveAttachConcurrency, nextTurnMessages, resolveHeavyTurnMs, resolveSharedAccountTurnMs,
} from "../src/config.js";
import { keyRingVar, KEY_RING_RETIRED } from "../../../test/support/key-ring-env.js";

/**
 * THE ATTACH POOL'S KNOBS (CLOUD-ROSTER-REATTACH-IS-SERIAL). The shipped defaults are asserted
 * here because every e2e guard injects its own, so a miswired default would pass the whole suite.
 */

const BASE = { DATABASE_URL_SESSION: "postgres://u:p@127.0.0.1:1/none" };

function refusal(env: Record<string, string>): WorkerConfigError {
  try {
    loadConfig({ ...BASE, ...env });
  } catch (e) {
    if (e instanceof WorkerConfigError) return e;
    throw e;
  }
  throw new Error("expected loadConfig to refuse");
}

describe("OHMAIL_BLANK_REPAIR", () => {
  it("reads the repair's mode, unset or empty as apply, and refuses any other value by name", () => {
    // The worker, the self-host organizer and the reconcile backstop all take their mode from here.
    expect(loadConfig(BASE).blankRepair).toBe("apply");
    expect(loadConfig({ ...BASE, OHMAIL_BLANK_REPAIR: "" }).blankRepair).toBe("apply");
    expect(loadConfig({ ...BASE, OHMAIL_BLANK_REPAIR: "off" }).blankRepair).toBe("off");
    expect(loadConfig({ ...BASE, OHMAIL_BLANK_REPAIR: "dry" }).blankRepair).toBe("dry");
    expect(loadConfig({ ...BASE, OHMAIL_BLANK_REPAIR: "apply" }).blankRepair).toBe("apply");
    // A mistyped `off` read as the default would repair: it refuses the boot instead.
    expect(refusal({ OHMAIL_BLANK_REPAIR: "of" }).configVar).toBe("OHMAIL_BLANK_REPAIR");
  });
});

describe("TF_SEARCH_PARTS_REFILL", () => {
  const MANAGED = { ENTITLEMENTS_URL: "https://plane.example", BILLING_PLANE_SECRET: "search-refill-fixture-token" };

  it("refills older documents on a person's own worker unless switched off, on a managed one only when switched on", () => {
    expect(loadConfig(BASE).searchPartsRefill).toBe(true);
    expect(loadConfig({ ...BASE, TF_SEARCH_PARTS_REFILL: "0" }).searchPartsRefill).toBe(false);
    expect(loadConfig({ ...BASE, ...MANAGED }).searchPartsRefill).toBe(false);
    expect(loadConfig({ ...BASE, ...MANAGED, TF_SEARCH_PARTS_REFILL: "" }).searchPartsRefill).toBe(false);
    expect(loadConfig({ ...BASE, ...MANAGED, TF_SEARCH_PARTS_REFILL: "1" }).searchPartsRefill).toBe(true);
    // A mistyped switch read as either default would be a guess: it refuses the boot instead.
    expect(refusal({ TF_SEARCH_PARTS_REFILL: "on" }).configVar).toBe("TF_SEARCH_PARTS_REFILL");
  });
});

describe("OHMAIL_INGEST_RUNS", () => {
  it("stores new letters in runs unless switched off, and refuses any other value by name", () => {
    expect(loadConfig(BASE).ingestRuns).toEqual({ maxMembers: 100, maxBodyBytes: 8 * 1024 * 1024, maxAgeMs: 10_000 });
    expect(loadConfig({ ...BASE, OHMAIL_INGEST_RUNS: "" }).ingestRuns).not.toBeNull();
    expect(loadConfig({ ...BASE, OHMAIL_INGEST_RUNS: "off" }).ingestRuns).toBeNull();
    expect(refusal({ OHMAIL_INGEST_RUNS: "on" }).configVar).toBe("OHMAIL_INGEST_RUNS");
  });
});

describe("attach concurrency and deadline", () => {
  it("ships four at once, a ceiling of eight and a three-minute deadline", () => {
    expect(DEFAULT_ATTACH_CONCURRENCY).toBe(4);
    expect(MAX_ATTACH_CONCURRENCY).toBe(8);
    expect(ATTACH_DEADLINE_MS).toBe(180_000);
  });

  it("reads TF_ATTACH_CONCURRENCY and refuses one outside 1 to 8 by name", () => {
    expect(loadConfig(BASE).attachConcurrency).toBe(DEFAULT_ATTACH_CONCURRENCY);
    expect(loadConfig({ ...BASE, TF_ATTACH_CONCURRENCY: "6" }).attachConcurrency).toBe(6);
    for (const bad of ["0", "9", "x"]) {
      expect(refusal({ TF_ATTACH_CONCURRENCY: bad }).configVar, bad).toBe("TF_ATTACH_CONCURRENCY");
    }
  });

  it("clamps a programmatic value instead of honouring it", () => {
    expect(resolveAttachConcurrency(undefined)).toBe(DEFAULT_ATTACH_CONCURRENCY);
    expect(resolveAttachConcurrency(32)).toBe(MAX_ATTACH_CONCURRENCY);
    expect(resolveAttachConcurrency(0)).toBe(1);
    expect(resolveAttachConcurrency(2.5)).toBe(1);
    expect(resolveAttachConcurrency(2)).toBe(2);
  });

  it("never cuts one stalled command short of the transport's own timeouts", () => {
    const transport = WORKER_NET_TIMEOUTS.connectionMs + WORKER_NET_TIMEOUTS.greetingMs + WORKER_NET_TIMEOUTS.socketMs;
    expect(ATTACH_DEADLINE_MS).toBeGreaterThanOrEqual(transport);
  });

  it("gives up on an attach before the row's sync-block grace runs out", () => {
    expect(ATTACH_DEADLINE_MS).toBeLessThan(DEFAULT_SYNC_BLOCK_GRACE_MS);
  });
});

describe("a turn's message limit, steered by the turn's length", () => {
  it("starts at 50 and keeps between 10 and 200, aiming at two-minute turns", () => {
    expect([TURN_START_MESSAGES, TURN_MIN_MESSAGES, TURN_MAX_MESSAGES, HEAVY_TURN_MS]).toEqual([50, 10, 200, 120_000]);
  });

  it("shrinks a long turn to the larger of half and its share, never below 10", () => {
    expect(nextTurnMessages(50, 240_000, 120_000, true)).toBe(25);
    expect(nextTurnMessages(50, 130_000, 120_000, true)).toBe(46);
    expect(nextTurnMessages(50, 10_000_000, 120_000, true)).toBe(25);
    expect(nextTurnMessages(12, 600_000, 120_000, false)).toBe(10);
  });

  it("grows a short turn that still owes mail to the smaller of double and its share, never above 200", () => {
    expect(nextTurnMessages(50, 30_000, 120_000, true)).toBe(100);
    expect(nextTurnMessages(50, 100_000, 120_000, true)).toBe(60);
    expect(nextTurnMessages(150, 1_000, 120_000, true)).toBe(200);
    expect(nextTurnMessages(200, 0, 120_000, true)).toBe(200);
  });

  it("keeps the limit for a short turn that owes nothing, or one on target", () => {
    expect(nextTurnMessages(50, 1_000, 120_000, false)).toBe(50);
    expect(nextTurnMessages(80, 120_000, 120_000, true)).toBe(80);
  });

  it("settles a store of one second a message at the target from either side", () => {
    // The fake clock: a turn costs one second per message plus a fixed five.
    for (const start of [TURN_START_MESSAGES, TURN_MIN_MESSAGES, TURN_MAX_MESSAGES]) {
      let n = start;
      for (let i = 0; i < 12; i++) n = nextTurnMessages(n, 5_000 + n * 1_000, HEAVY_TURN_MS, true);
      expect(n, `from ${start}`).toBeGreaterThanOrEqual(110);
      expect(n, `from ${start}`).toBeLessThanOrEqual(120);
    }
  });

  it("takes a positive whole target and refuses anything else by name", () => {
    expect(resolveHeavyTurnMs(undefined)).toBe(HEAVY_TURN_MS);
    expect(resolveHeavyTurnMs(1)).toBe(1);
    for (const bad of [0, -5, 2.5, Number.NaN]) {
      expect(() => resolveHeavyTurnMs(bad), String(bad)).toThrow(WorkerConfigError);
      expect(() => resolveSharedAccountTurnMs(bad, HEAVY_TURN_MS), String(bad)).toThrow(WorkerConfigError);
    }
  });

  it("aims at a 25 s turn beside a mailbox of the same account, never longer than the lone target", () => {
    expect(resolveSharedAccountTurnMs(undefined, HEAVY_TURN_MS)).toBe(SHARED_ACCOUNT_TURN_MS);
    expect(SHARED_ACCOUNT_TURN_MS).toBe(25_000);
    expect(resolveSharedAccountTurnMs(undefined, 1_000)).toBe(1_000);
    expect(resolveSharedAccountTurnMs(7, HEAVY_TURN_MS)).toBe(7);
  });
});

describe("the 5xx poll's own credential, TF_SIGNAL_*", () => {
  const TOKEN = ["signal", "fixture", "value"].join("-");
  const TEAM = ["team", "fixture"].join("_");
  const PAIR = { ...BASE, TF_SIGNAL_VERCEL_TOKEN: TOKEN, TF_SIGNAL_VERCEL_TEAM_ID: TEAM };

  it("the worker's pair arms the poll; the API's VERCEL_* names arm nothing", () => {
    expect(loadConfig(BASE).signals).toBeUndefined();
    expect(loadConfig({ ...BASE, VERCEL_TOKEN: TOKEN, VERCEL_TEAM_ID: TEAM }).signals).toBeUndefined();
    expect(loadConfig({ ...PAIR, TF_SIGNAL_PROJECTS: "ohmail-api,ohmail-web" }).signals).toEqual({
      env: { VERCEL_TOKEN: TOKEN, VERCEL_TEAM_ID: TEAM, VERCEL_SIGNAL_PROJECTS: "ohmail-api,ohmail-web" },
      deliberate: [],
    });
  });

  it("TF_SIGNAL_SSE_OFF=1 counts the stream's 503 as deliberate, any other value counts it as an error", () => {
    expect(loadConfig({ ...PAIR, TF_SIGNAL_SSE_OFF: "1" }).signals?.deliberate).toEqual([SSE_DISABLED_REFUSAL]);
    for (const v of ["0", "true", ""]) {
      expect(loadConfig({ ...PAIR, TF_SIGNAL_SSE_OFF: v }).signals?.deliberate, v).toEqual([]);
    }
  });

  it("half a pair boots and builds a port that answers unconfigured and asks nothing", async () => {
    const window = { start: new Date(Date.now() - 600_000), end: new Date(Date.now() - 300_000) };
    for (const half of [{ TF_SIGNAL_VERCEL_TOKEN: TOKEN }, { TF_SIGNAL_VERCEL_TEAM_ID: TEAM, VERCEL_TOKEN: TOKEN }]) {
      const signals = loadConfig({ ...BASE, ...half }).signals;
      expect(signals, JSON.stringify(Object.keys(half))).toBeDefined();
      const asked: unknown[] = [];
      const port = makePlatformSignalPort(signals!.env, { fetchImpl: (async (u: unknown) => { asked.push(u); return new Response("{}"); }) as typeof fetch });
      expect(await port.fetch(window)).toEqual({ unconfigured: true });
      expect(asked).toEqual([]);
    }
  });
});

describe("the key ring's retired versions", () => {
  const KEY_ONE = "a".repeat(64);
  const KEY_TWO = "b".repeat(64);

  it("carries the declaration beside the ring, and nothing retired as 0", () => {
    const cfg = loadConfig({ ...BASE, [keyRingVar(2)]: KEY_TWO, [KEY_RING_RETIRED]: "1" });
    expect(cfg.kekRetiredThrough).toBe(1);
    expect(cfg.kek).toMatchObject({ active: 2, count: 1 });
    expect(cfg.keyProvider?.currentKeyVersion()).toBe(2);
    expect(loadConfig({ ...BASE, [keyRingVar(1)]: KEY_ONE }).kekRetiredThrough).toBe(0);
  });

  it("a ring the declaration contradicts refuses the boot with the loader's reason, never a key", () => {
    // Logged as `configVar` and `reason`: before, a ring refusal reached the log as its class alone, so a
    // worker refusing to start after a retirement said nothing about why.
    const e = refusal({ [keyRingVar(1)]: KEY_ONE, [keyRingVar(2)]: KEY_TWO, [KEY_RING_RETIRED]: "1" });
    expect(e.configVar).toBe(`${keyRingVar(1).slice(0, -1)}<n>`);
    expect(e.remedy).toContain(`${keyRingVar(1)} is set`);
    expect(`${e.message} ${e.remedy}`).not.toContain(KEY_ONE);
    expect(`${e.message} ${e.remedy}`).not.toContain(KEY_TWO);
  });
});

describe("the lock's heartbeat and the spare's retry", () => {
  it("ships a heartbeat whose three missed proofs end inside the pager's window, and a retry inside the serving floor", () => {
    expect(LOCK_UNPROVEN_HEARTBEATS).toBe(3);
    const pager = DEFAULT_ALERT_THRESHOLDS.leaderStaleMs;
    expect(DEFAULT_LOCK_HEARTBEAT_MS * LOCK_UNPROVEN_HEARTBEATS).toBeLessThanOrEqual(pager);
    // …and so does the largest heartbeat a deployment can set: a leader that is not sure has stopped
    // by the time the pager says nobody leads.
    expect(MAX_LOCK_HEARTBEAT_MS * LOCK_UNPROVEN_HEARTBEATS).toBeLessThanOrEqual(pager);
    expect(DEFAULT_STANDBY_RETRY_MS).toBeLessThanOrEqual(MAX_STANDBY_RETRY_MS);
    expect(loadConfig(BASE)).toMatchObject({
      lockHeartbeatMs: DEFAULT_LOCK_HEARTBEAT_MS, standbyRetryMs: DEFAULT_STANDBY_RETRY_MS,
    });
  });

  it("reads TF_LOCK_HEARTBEAT_MS and refuses one outside 1 s to 40 s by name", () => {
    expect(loadConfig({ ...BASE, TF_LOCK_HEARTBEAT_MS: "1000" }).lockHeartbeatMs).toBe(MIN_LOCK_HEARTBEAT_MS);
    expect(loadConfig({ ...BASE, TF_LOCK_HEARTBEAT_MS: "40000" }).lockHeartbeatMs).toBe(MAX_LOCK_HEARTBEAT_MS);
    // 0 makes the bound 0 (a leader that stands down at every tick); past 40 s three proofs outlast the
    // pager's window; past what a timer holds the lock would be verified every millisecond.
    for (const bad of ["0", "999", "40001", "2147483648"]) {
      expect(refusal({ TF_LOCK_HEARTBEAT_MS: bad }).configVar, bad).toBe("TF_LOCK_HEARTBEAT_MS");
    }
  });

  it("reads TF_STANDBY_RETRY_MS and refuses one above a minute by name", () => {
    expect(loadConfig({ ...BASE, TF_STANDBY_RETRY_MS: "60000" }).standbyRetryMs).toBe(MAX_STANDBY_RETRY_MS);
    // A spare asks for the lock at least once inside any serving bound; past what a timer holds it
    // would dial for it every millisecond.
    for (const bad of ["60001", "2147483648"]) {
      expect(refusal({ TF_STANDBY_RETRY_MS: bad }).configVar, bad).toBe("TF_STANDBY_RETRY_MS");
    }
  });
});

describe("the calendar's settings", () => {
  /** The managed marker: the billing plane's pair, fixture values. */
  const MANAGED = { ENTITLEMENTS_URL: "https://plane.example", BILLING_PLANE_SECRET: "calendar-policy-fixture-token" };
  const ON = { OHMAIL_CALENDAR: "1" };

  it("keeps no calendar without the word, and refuses a word that is neither 1 nor 0", () => {
    expect(loadConfig({ ...BASE }).calendar).toBeNull();
    expect(loadConfig({ ...BASE, OHMAIL_CALENDAR: "0" }).calendar).toBeNull();
    expect(refusal({ OHMAIL_CALENDAR: "yes" }).configVar).toBe("OHMAIL_CALENDAR");
    expect(loadConfig({ ...BASE, ...ON }).calendar).toEqual({ policy: "cloud", google: null, microsoft: null, noticeOrigin: null });
  });

  it.each([
    [undefined, undefined],
    ["", undefined],
    [" ", undefined],
    ["  ", undefined],
    ["0", undefined],
    ["1", true],
    ["microsoft", ["microsoft"]],
    [" google, caldav,,ics ,google ", ["google", "caldav", "ics"]],
  ] as const)("reads a provider selection %s even with empty entries", (value, expected) => {
    expect(loadConfig({ ...BASE, ...ON, OHCAL_PROVIDER_FIXES: value }).calendar?.fixes).toEqual(expected);
  });
  it("names an unknown provider when refusing the fixes switch", () => {
    expect(refusal({ ...ON, OHCAL_PROVIDER_FIXES: "google,unknown" }).message).toMatch(
      /OHCAL_PROVIDER_FIXES.*unknown/,
    );
  });
  it("reads the provider fixes switch: unset, empty and 0 are off, 1 is on, malformed values refuse the start by name", () => {
    expect(loadConfig({ ...BASE, ...ON }).calendar?.fixes).toBeUndefined();
    // Turning it off by writing 0, or a compose file that passes an empty value, must never stop the worker.
    for (const off of ["", " ", "0"]) {
      expect(loadConfig({ ...BASE, ...ON, OHCAL_PROVIDER_FIXES: off }).calendar, JSON.stringify(off))
        .toEqual({ policy: "cloud", google: null, microsoft: null, noticeOrigin: null });
      expect(loadConfig({ ...BASE, OHCAL_PROVIDER_FIXES: off }).calendar, JSON.stringify(off)).toBeNull();
    }
    expect(loadConfig({ ...BASE, ...ON, OHCAL_PROVIDER_FIXES: "1" }).calendar?.fixes).toBe(true);
    for (const bad of [", ,", " 1", "1 ", "01", "true", "on", "yes", "2"]) {
      expect(refusal({ ...ON, OHCAL_PROVIDER_FIXES: bad }).configVar, JSON.stringify(bad)).toBe("OHCAL_PROVIDER_FIXES");
      expect(refusal({ OHCAL_PROVIDER_FIXES: bad }).configVar, JSON.stringify(bad)).toBe("OHCAL_PROVIDER_FIXES");
    }
  });

  it("is `cloud` on a managed worker whatever OHCAL_ALLOW_PRIVATE says, and `own-network` on a person's own only by exactly 1", () => {
    expect(loadConfig({ ...BASE, ...ON, ...MANAGED, OHCAL_ALLOW_PRIVATE: "1" }).calendar?.policy).toBe("cloud");
    expect(loadConfig({ ...BASE, ...ON, OHCAL_ALLOW_PRIVATE: "1" }).calendar?.policy).toBe("own-network");
    for (const loose of ["true", "yes", " 1", "01", ""]) {
      expect(loadConfig({ ...BASE, ...ON, OHCAL_ALLOW_PRIVATE: loose }).calendar?.policy, JSON.stringify(loose)).toBe("cloud");
    }
  });

  it("serves Google with both of its registration's halves, and refuses one alone by the missing one's name", () => {
    const both = loadConfig({ ...BASE, ...ON, OHCAL_GOOGLE_CLIENT_ID: "id.example", OHCAL_GOOGLE_CLIENT_SECRET: "calendar-google-fixture" });
    expect(both.calendar?.google).toEqual({ clientId: "id.example", clientSecret: "calendar-google-fixture" });
    expect(refusal({ ...ON, OHCAL_GOOGLE_CLIENT_ID: "id.example" }).configVar).toBe("OHCAL_GOOGLE_CLIENT_SECRET");
    expect(refusal({ ...ON, OHCAL_GOOGLE_CLIENT_SECRET: "calendar-google-fixture" }).configVar).toBe("OHCAL_GOOGLE_CLIENT_ID");
  });

  it.each([undefined, "", "   ", "0", "1", "shadow"])("reads OHCAL_SAVE_LANE set to %s", value => {
    const calendar = loadConfig({ ...BASE, ...ON, OHCAL_SAVE_LANE: value }).calendar;
    expect(calendar?.saveLane).toBe(value === "1" || value === "shadow" ? value : undefined);
  });

  it.each([undefined, "", "   ", "1", "2"])(
    "reads OHCAL_READ_LANES set to %s (spaces alone default to one reader)", value => {
      const config = loadConfig({ ...BASE, ...ON, OHCAL_SAVE_LANE: "1", OHCAL_READ_LANES: value });
      expect(config.calendar?.readLanes).toBe(value === "2" ? 2 : 1);
    },
  );

  it("only allows a second calendar reader beside a protected save lane", () => {
    for (const value of ["true", " 1", "2", "on", "off", "Shadow"])
      expect(refusal({ ...ON, OHCAL_SAVE_LANE: value }).configVar).toBe("OHCAL_SAVE_LANE");
    // The readers' word is read beside a save lane that is on, and only there (off: the case below).
    for (const value of ["0", "3", " 1", "two"])
      expect(refusal({ ...ON, OHCAL_SAVE_LANE: "1", OHCAL_READ_LANES: value }).configVar).toBe("OHCAL_READ_LANES");
    for (const value of ["0", "2", "3", " 1", "two"])
      expect(refusal({ ...ON, OHCAL_SAVE_LANE: "shadow", OHCAL_READ_LANES: value }).configVar).toBe("OHCAL_READ_LANES");
    expect(loadConfig({ ...BASE, ...ON, OHCAL_SAVE_LANE: "shadow" }).calendar).toMatchObject({
      saveLane: "shadow",
    });
    expect(
      loadConfig({ ...BASE, ...ON, OHCAL_SAVE_LANE: "1", OHCAL_READ_LANES: "2" }).calendar,
    ).toMatchObject({ saveLane: "1", readLanes: 2 });
  });
  it("reads an empty or zero save lane as off, so switching it off never stops the worker", () => {
    // A compose file hands every variable it names, set or not, as an empty word; `0` is how a switch is turned off.
    const unset = loadConfig({ ...BASE, ...ON }).calendar;
    expect(unset).not.toHaveProperty("saveLane");
    expect(unset).not.toHaveProperty("readLanes");
    for (const value of ["", "0"]) {
      expect(loadConfig({ ...BASE, ...ON, OHCAL_SAVE_LANE: value }).calendar).toEqual(unset);
      expect(loadConfig({ ...BASE, ...ON, OHCAL_SAVE_LANE: value, OHCAL_READ_LANES: "" }).calendar).toEqual(unset);
      expect(loadConfig({ ...BASE, ...ON, OHCAL_SAVE_LANE: value, OHCAL_READ_LANES: "1" }).calendar).toEqual(unset);
    }
    expect(loadConfig({ ...BASE, ...ON, OHCAL_SAVE_LANE: "1", OHCAL_READ_LANES: "" }).calendar).toMatchObject({ saveLane: "1", readLanes: 1 });
    // With the calendar off, the save switch is still validated but there are no readers.
    expect(refusal({ OHCAL_SAVE_LANE: "bad" }).configVar).toBe("OHCAL_SAVE_LANE");
    expect(loadConfig({ ...BASE, OHCAL_SAVE_LANE: "1", OHCAL_READ_LANES: "bad" }).calendar).toBeNull();
    expect(loadConfig({ ...BASE, OHCAL_SAVE_LANE: "0" }).calendar).toBeNull();
  });
  it("does not read the readers' word while the save lane is off, so a word left behind never stops the worker", () => {
    // After a trial with two readers the lane is switched off by its own word alone; the readers' word stays in the file.
    const unset = loadConfig({ ...BASE, ...ON }).calendar;
    for (const lane of [undefined, "", "   ", "0"]) {
      for (const readers of ["2", "0", "1", "", "3", " 1", "two"]) {
        const env = { ...BASE, ...ON, ...(lane !== undefined && { OHCAL_SAVE_LANE: lane }), OHCAL_READ_LANES: readers };
        expect(loadConfig(env).calendar, `lane ${String(lane)}, readers ${readers}`).toEqual(unset);
      }
    }
    // Beside a lane that is on it is still read: one reader with a lane that only counts, two only with a lane that runs.
    expect(loadConfig({ ...BASE, ...ON, OHCAL_SAVE_LANE: "shadow", OHCAL_READ_LANES: "1" }).calendar).toMatchObject({ saveLane: "shadow", readLanes: 1 });
    expect(refusal({ ...ON, OHCAL_SAVE_LANE: "shadow", OHCAL_READ_LANES: "2" }).configVar).toBe("OHCAL_READ_LANES");
    expect(refusal({ ...ON, OHCAL_SAVE_LANE: "1", OHCAL_READ_LANES: "two" }).configVar).toBe("OHCAL_READ_LANES");
  });
  it("reads the provider fixes switch and the save lane's each by its own word, together or alone", () => {
    const plain = { policy: "cloud", google: null, microsoft: null, noticeOrigin: null };
    const word = (name: string, value: string | undefined) => (value === undefined ? {} : { [name]: value });
    // Both on: the calendar's settings carry both, the lane that only counts and the lane that runs alike.
    for (const lane of ["shadow", "1"]) {
      expect(loadConfig({ ...BASE, ...ON, OHCAL_PROVIDER_FIXES: "1", OHCAL_SAVE_LANE: lane }).calendar, lane)
        .toStrictEqual({ ...plain, fixes: true, saveLane: lane, readLanes: 1 });
    }
    expect(loadConfig({ ...BASE, ...ON, OHCAL_PROVIDER_FIXES: "1", OHCAL_SAVE_LANE: "1", OHCAL_READ_LANES: "2" }).calendar)
      .toStrictEqual({ ...plain, fixes: true, saveLane: "1", readLanes: 2 });
    // One on, the other unset, empty or 0: only the one that is on, and nothing of the other.
    for (const off of [undefined, "", "0"]) {
      expect(loadConfig({ ...BASE, ...ON, OHCAL_PROVIDER_FIXES: "1", ...word("OHCAL_SAVE_LANE", off) }).calendar, `fixes on, lane ${String(off)}`)
        .toStrictEqual({ ...plain, fixes: true });
      for (const lane of ["shadow", "1"]) {
        expect(loadConfig({ ...BASE, ...ON, OHCAL_SAVE_LANE: lane, ...word("OHCAL_PROVIDER_FIXES", off) }).calendar, `lane ${lane}, fixes ${String(off)}`)
          .toStrictEqual({ ...plain, saveLane: lane, readLanes: 1 });
      }
    }
    // A mistyped word refuses the start by its own variable's name, whatever the other switch says.
    for (const lane of [undefined, "", "0", "shadow", "1"]) {
      expect(refusal({ ...ON, OHCAL_PROVIDER_FIXES: "on", ...word("OHCAL_SAVE_LANE", lane) }).configVar, `lane ${String(lane)}`)
        .toBe("OHCAL_PROVIDER_FIXES");
    }
    for (const fixes of [undefined, "", "0", "1"]) {
      expect(refusal({ ...ON, OHCAL_SAVE_LANE: "on", ...word("OHCAL_PROVIDER_FIXES", fixes) }).configVar, `fixes ${String(fixes)}`)
        .toBe("OHCAL_SAVE_LANE");
      expect(refusal({ ...ON, OHCAL_SAVE_LANE: "1", OHCAL_READ_LANES: "two", ...word("OHCAL_PROVIDER_FIXES", fixes) }).configVar, `readers, fixes ${String(fixes)}`)
        .toBe("OHCAL_READ_LANES");
    }
  });
  it("serves Microsoft by its switch alone, at its own address unless a person's own worker names another", () => {
    expect(loadConfig({ ...BASE, ...ON, OHCAL_MICROSOFT: "1" }).calendar?.microsoft).toEqual({ graphBase: null });
    expect(loadConfig({ ...BASE, ...ON, OHCAL_MICROSOFT: "1", OHCAL_MS_GRAPH_BASE: "http://127.0.0.1:8822/v1.0" }).calendar?.microsoft)
      .toEqual({ graphBase: "http://127.0.0.1:8822/v1.0" });
    expect(refusal({ ...ON, ...MANAGED, OHCAL_MICROSOFT: "1", OHCAL_MS_GRAPH_BASE: "https://graph.example/v1.0" }).configVar)
      .toBe("OHCAL_MS_GRAPH_BASE");
    expect(refusal({ ...ON, OHCAL_MS_GRAPH_BASE: "http://127.0.0.1:8822/v1.0" }).configVar).toBe("OHCAL_MS_GRAPH_BASE");
  });

  it("takes a notice address only as a bare https origin with a public name, never a value in the refusal", () => {
    expect(loadConfig({ ...BASE, ...ON, OHCAL_NOTICE_ORIGIN: "https://cal.example.org" }).calendar?.noticeOrigin)
      .toBe("https://cal.example.org");
    for (const bad of ["http://cal.example.org", "https://cal.example.org/hook", "https://cal.example.org?x=1", "https://u@cal.example.org",
      "https://127.0.0.1", "https://localhost", "not an address"]) {
      const e = refusal({ ...ON, OHCAL_NOTICE_ORIGIN: bad });
      expect(e.configVar, bad).toBe("OHCAL_NOTICE_ORIGIN");
      expect(`${e.message} ${e.remedy ?? ""}`).not.toContain(bad);
    }
  });
});

it("uses the cron bearer for details only without a dedicated health credential", () => {
  const cron = crypto.randomUUID();
  const dedicated = crypto.randomUUID();
  const config = { ...BASE, TF_API_CRON_URL: "https://example.invalid", TF_API_CRON_SECRET: cron };
  expect(loadConfig(BASE).healthDetailSecret).toBeUndefined();
  expect(loadConfig(config).healthDetailSecret === cron).toBe(true);
  expect(loadConfig({ ...config, TF_HEALTH_SECRET: dedicated }).healthDetailSecret === dedicated).toBe(true);
});

it("allows the worker to turn off INBOX IDLE without changing the fleet limit", () => {
  const off = loadConfig({ ...BASE, TF_IMAP_IDLE: "0" });
  expect(off.imapIdle).toBe(false);
  expect(loadConfig({ ...BASE, TF_IMAP_IDLE: "1" }).imapIdle).toBe(true);
  expect(off.maxMailboxes).toBe(loadConfig(BASE).maxMailboxes);
});

it("keeps the existing IDLE connection by default when it avoids extra polls", () => {
  expect(loadConfig(BASE).imapIdle).toBe(true);
});

describe("worker cost counters", () => {
  it.each([undefined, "", "   ", "0", "1"])("reads TF_WORKER_METER set to %s", value => {
    expect(loadConfig({ ...BASE, TF_WORKER_METER: value }).meter).toBe(value === "1");
  });
  it.each([undefined, "", "   ", "0", "60000"])("reads TF_WORKER_COST_LOG_MS set to %s", value => {
    expect(loadConfig({ ...BASE, TF_WORKER_COST_LOG_MS: value }).costLogMs).toBe(value === "60000" ? 60000 : 0);
  });
  it("defaults to off and permits a silent meter", () => {
    expect(loadConfig(BASE)).toMatchObject({ meter: false, costLogMs: 0 });
    expect(loadConfig({ ...BASE, TF_WORKER_METER: "" }).meter).toBe(false);
    expect(loadConfig({ ...BASE, TF_WORKER_METER: "   " }).meter).toBe(false);
    expect(loadConfig({ ...BASE, TF_WORKER_METER: "1" })).toMatchObject({ meter: true, costLogMs: 0 });
    expect(loadConfig({ ...BASE, TF_WORKER_METER: "0", TF_WORKER_COST_LOG_MS: "60000" }))
      .toMatchObject({ meter: false, costLogMs: 60000 });
  });
  it.each(["1", "59999", "-1", "NaN", "2147483648"])("refuses unsafe log interval %s", value => {
    expect(refusal({ TF_WORKER_COST_LOG_MS: value }).configVar).toBe("TF_WORKER_COST_LOG_MS");
  });
  it("refuses an unknown meter setting", () => {
    expect(refusal({ TF_WORKER_METER: "yes" }).configVar).toBe("TF_WORKER_METER");
  });
});

describe("the return of held letters from known people, TF_GATE_RETURN", () => {
  it.each([[undefined, "on"], ["", "on"], ["   ", "on"], [" on ", "on"], ["off", "off"], ["0", "off"]] as const)("reads %s as %s", (value, mode) => {
    expect(loadConfig({ ...BASE, TF_GATE_RETURN: value }).gateReturn).toBe(mode);
  });
  it.each(["1", "shadow", "OFF"])("refuses %s by name", (value) => {
    expect(refusal({ TF_GATE_RETURN: value }).configVar).toBe("TF_GATE_RETURN");
  });
});

describe("the folder watch switch, TF_FOLDER_WATCH", () => {
  it.each([undefined, "", "   ", "0", "off", " off "])("reads %s as off, the same as unset", (value) => {
    expect(loadConfig({ ...BASE, TF_FOLDER_WATCH: value }).folderWatch).toBe("off");
  });
  it.each(["shadow", "on", " on "])("reads %s", (value) => {
    expect(loadConfig({ ...BASE, TF_FOLDER_WATCH: value }).folderWatch).toBe(value.trim());
  });
  it.each(["1", "yes", "ON", "invalid"])("refuses %s by name", (value) => {
    expect(refusal({ TF_FOLDER_WATCH: value }).configVar).toBe("TF_FOLDER_WATCH");
  });
  it.each([undefined, "", "   ", "0"])("caps listening connections at 200 per process when TF_FOLDER_WATCH_MAX is %s", (value) => {
    for (const mode of ["shadow", "on"]) {
      expect(loadConfig({ ...BASE, TF_FOLDER_WATCH: mode, TF_FOLDER_WATCH_MAX: value }).folderWatchMax).toBe(200);
    }
  });
  it.each([["1", 1], ["50", 50], [" 2000 ", 2000]] as const)("reads TF_FOLDER_WATCH_MAX %s", (value, max) => {
    for (const mode of ["shadow", "on"]) {
      expect(loadConfig({ ...BASE, TF_FOLDER_WATCH: mode, TF_FOLDER_WATCH_MAX: value }).folderWatchMax).toBe(max);
    }
  });
  it.each(["-1", "1.5", "many", "100001"])("refuses TF_FOLDER_WATCH_MAX %s by name while the watch is shadow or on", (value) => {
    for (const mode of ["shadow", "on"]) {
      expect(refusal({ TF_FOLDER_WATCH: mode, TF_FOLDER_WATCH_MAX: value }).configVar).toBe("TF_FOLDER_WATCH_MAX");
    }
  });
  // Off ignores the cap entirely: a stale or mistyped cap never stops a worker that is not watching.
  it.each(["-1", "1.5", "many", "100001", "50"])("ignores TF_FOLDER_WATCH_MAX %s while the watch is off", (value) => {
    for (const mode of [undefined, "", "0", "off"]) {
      expect(loadConfig({ ...BASE, TF_FOLDER_WATCH: mode, TF_FOLDER_WATCH_MAX: value }).folderWatchMax).toBeUndefined();
    }
  });
});

describe("the folder skip switch, TF_FOLDER_SKIP", () => {
  it.each([undefined, "", "   ", "0", "off", " off "])("reads %s as off, the same as unset", (value) => {
    expect(loadConfig({ ...BASE, TF_FOLDER_SKIP: value }).folderSkip).toBe("off");
  });
  it.each(["shadow", "on", " on "])("reads %s", (value) => {
    expect(loadConfig({ ...BASE, TF_FOLDER_SKIP: value }).folderSkip).toBe(value.trim());
  });
  it.each(["1", "yes", "ON", "invalid"])("refuses %s by name", (value) => {
    expect(refusal({ TF_FOLDER_SKIP: value }).configVar).toBe("TF_FOLDER_SKIP");
  });
});
