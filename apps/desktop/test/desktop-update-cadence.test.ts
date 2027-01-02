/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

import {
  announceUpdate,
  currentUpdateOffer,
  currentVersion,
  holdFilesForRestart,
  holdForRestart,
  putUpdateAway,
  resetUpdateStoreForTests,
  RESTART_FLUSH_MS,
  setSendsGoFirst,
  setSendWaits,
  UPDATE_PERIOD_MS,
} from "@ohmail/app-logic/doors/app-update";
import {
  checkDue,
  CHECK_EVERY_MS,
  HOLD_RENEW_MS,
  installRefused,
  lineOf,
  POLL_EVERY_MS,
  REQUEST_RETRIES,
  startLeaveSave,
  startUpdateCadence,
} from "../src/update-cadence.js";
import type { UpdateReport } from "../src/update.js";

/**
 * ═══ THE APP LOOKS FOR ITS OWN UPDATE EVERY HOUR ═════════════════════════════════════════════
 *
 * The native process checks the signed release feed shortly after the window opens and whenever
 * somebody asks it to. That is the right shape and it had one gap: a window that is never closed
 * never asked again — and this is a mail client, the archetype of a window nobody closes. So
 * "checks at launch" was, for the people who use it most, "checked once, in March".
 *
 * What is driven here is the cadence and nothing else. The check itself does not move: the one
 * pinned endpoint, the signature verification, the version guard read out of signed material and
 * the install all stay in the native process, and this file cannot reach any of them. The
 * cadence asks for the LAUNCH check on a schedule — not the menu press, which is a person
 * asking and is therefore answered out loud — and only where the shell's own state says a check
 * would start at all.
 *
 * The clock is the subject, so the clock is a seam: no real timers, no real shell.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-09-03T09:00:00Z");
const VERSION = "0.15.0";
const NEXT = "0.15.1";

const report = (over: Partial<UpdateReport> = {}): UpdateReport => ({
  version: VERSION,
  state: "idle",
  offered: null,
  /* AN APPIMAGE, because that is the install this whole cadence is about: the three kinds that can
     replace their own files are the only ones the shell checks for at all, and on Linux the
     AppImage is the one of them. A copy a package manager owns answers `canCheck: false` for the
     life of the process — the case at the bottom of this file. */
  installKind: "appimage",
  canCheck: true,
  canInstall: false,
  notStartedAt: null,
  pressedAt: null,
  lastCheckedAt: START,
  lastResult: "upToDate",
  closing: false,
  autoInstall: false,
  held: false,
  installsOnQuit: false,
  installFailedAt: null,
  autoInstallsAt: null,
  ...over,
});

/** The shell, as a value: what it answers, and what it was asked to do. */
function shell(answer: () => UpdateReport | null) {
  const polls: number[] = [];
  const presses: number[] = [];
  let push: ((r: UpdateReport) => void) | null = null;
  let menuAsk: (() => void) | null = null;
  return {
    polls,
    presses,
    tell: (r: UpdateReport) => push?.(r),
    /** The menu's Restart, asking the window. */
    ask: () => menuAsk?.(),
    options: {
      asked: async (run: () => void) => {
        menuAsk = run;
        return () => {
          menuAsk = null;
        };
      },
      press: async () => {
        presses.push(presses.length);
      },
      read: async () => answer(),
      poll: async () => {
        polls.push(polls.length);
      },
      listen: async (show: (r: UpdateReport) => void) => {
        push = show;
        return () => {
          push = null;
        };
      },
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  resetUpdateStoreForTests();
  window.localStorage.clear();
});

/**
 * Move the wall clock and the timers TOGETHER, in poll-sized steps.
 *
 * Advancing the clock in one jump and the timers afterwards is not the same experiment: every
 * tick in the jump would then see the same far-future instant, which is a machine that woke up
 * once, not a day of quarter-hours passing. Only the suspend test does that deliberately.
 */
async function run(clock: { at: number }, by: number): Promise<void> {
  for (let left = by; left > 0; left -= POLL_EVERY_MS) {
    const step = Math.min(POLL_EVERY_MS, left);
    clock.at += step;
    await vi.advanceTimersByTimeAsync(step);
  }
}

/**
 * THE MODULE, PARSED — the input every source assertion below reads.
 *
 * ── WHY THE SOURCE AT ALL ────────────────────────────────────────────────────────────────────
 *
 * Two of the things this file pins cannot be seen from outside the module: which of two opaque
 * command names the schedule asks for, and whether a rule is written once or twice. Both are
 * decisions about the shape of the code, so the code is what is read.
 *
 * ── AND WHY A PARSE RATHER THAN A REGEX, WHICH THIS FILE TRIED FOUR TIMES ───────────────────
 *
 * `one-ui-census.test.ts` already carries this lesson — *"the scan is AST-based (text scanning
 * was defeated three times over there)"* — and it was re-learned here rather than read. A text
 * count over this module has to decide what is code and what is prose, and every rule for that
 * failed in a way that was silent in one direction or the other:
 *
 *   · counting the raw file — the next paragraph that names the identifier fails the guard over
 *     a defect that is not there, which is how a guard ends up switched off;
 *   · stripping block comments first — a line comment holding an unpaired opener starts a block
 *     that closes at the next terminator, deleting the real code between;
 *   · stripping line comments first — every doc comment whose terminator shares a line with a
 *     `//` breaks the same way, and that is the prevailing style for a one-line note with a URL;
 *   · one alternating pass — sound for comments, and still blind to an opener inside a string,
 *     which opens a span that swallows an added call as far as the next terminator.
 *
 * Each of those hid a third feeder from a guard whose whole job is to notice one. A parser has
 * no such ambiguity: comments are trivia and are not nodes, and a `/*` inside a string is a
 * string. The counts below are over CALL EXPRESSIONS and ASSIGNMENTS, so they are indifferent to
 * spelling as well — spacing, `void`, an arrow body, a renamed argument, `||=`, a value that is
 * an expression rather than a literal.
 *
 * Resolved from the run's own directory rather than from `import.meta.url`, because this file
 * runs under jsdom where that is not a file URL. The suite runs from the repository root, and
 * the length check is what makes a wrong root fail loudly instead of finding nothing and passing.
 */
function cadenceModule(): ts.SourceFile {
  const path = resolve(process.cwd(), "apps/desktop/src/update-cadence.ts");
  const src = readFileSync(path, "utf8");
  expect(src.length, "the module under assertion was not found").toBeGreaterThan(2000);
  return ts.createSourceFile(path, src, ts.ScriptTarget.Latest, true);
}

/** Every node in the module, in one flat walk. */
function nodesOf(root: ts.SourceFile): ts.Node[] {
  const out: ts.Node[] = [];
  const walk = (node: ts.Node): void => {
    out.push(node);
    node.forEachChild(walk);
  };
  walk(root);
  return out;
}

/** How many times `name(…)` is CALLED — however the call is spelled or the argument named. */
function callsTo(root: ts.SourceFile, name: string): number {
  return nodesOf(root).filter(
    (n) => ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === name,
  ).length;
}

/**
 * Every write of `name`, and the VALUE each one gives it.
 *
 * Assignments of any operator, AND the declaration's own initializer — which is a write like any
 * other and the one a matcher for assignments cannot see. Leaving it out left the latch's `let`
 * line unguarded: flipped to `true` it starts every window latched, so a window whose first
 * report is not `idle` gives up after one poll and never checks again, and nothing said so.
 */
function writesTo(root: ts.SourceFile, name: string): Array<{ at: ts.Node; value: ts.Node }> {
  return nodesOf(root).flatMap((n) => {
    if (
      ts.isBinaryExpression(n) &&
      ts.isIdentifier(n.left) &&
      n.left.text === name &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    ) {
      return [{ at: n as ts.Node, value: n.right as ts.Node }];
    }
    if (
      ts.isVariableDeclaration(n) &&
      ts.isIdentifier(n.name) &&
      n.name.text === name &&
      n.initializer !== undefined
    ) {
      return [{ at: n as ts.Node, value: n.initializer }];
    }
    return [];
  });
}

/** Does `outer` lexically contain `inner`? */
function contains(root: ts.SourceFile, outer: ts.Node, inner: ts.Node): boolean {
  return inner.getStart(root) >= outer.getStart(root) && inner.end <= outer.end;
}

/**
 * The one `if` inside `where` whose condition has the SHAPE `is` recognises.
 *
 * Structurally, not by the condition's source text: this file's own header records four ways a
 * text match defeated these guards, and a condition pinned by spelling adds a fifth — a wrapped
 * line or a comparison written the other way round turns the guard red over a defect that is not
 * there, which the header names as how a guard ends up switched off.
 */
function branchOn(
  root: ts.SourceFile,
  where: ts.Node,
  what: string,
  is: (condition: ts.Expression) => boolean,
): ts.IfStatement {
  const found = nodesOf(root).filter(
    (n): n is ts.IfStatement =>
      ts.isIfStatement(n) && contains(root, where, n) && is(n.expression),
  );
  expect(found.map((n) => n.getText(root)), `one \`if\` testing ${what}`).toHaveLength(1);
  return found[0]!;
}

/** `<name>(…)` — a call, whatever it is passed. */
const callTo = (name: string) => (c: ts.Expression): boolean =>
  ts.isCallExpression(c) && ts.isIdentifier(c.expression) && c.expression.text === name;

/** `… === "<text>"` or `"<text>" === …` — an equality against one string, either way round. */
const comparedTo = (text: string) => (c: ts.Expression): boolean => {
  if (!ts.isBinaryExpression(c)) return false;
  if (c.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken) return false;
  return [c.left, c.right].some((side) => ts.isStringLiteral(side) && side.text === text);
};

/**
 * The one node matching `pick`, and an assertion that there IS only one.
 *
 * NEVER `find`, which takes the first hit and cannot tell "the thing I meant" from "a decoy
 * above it". A helper extracted over the real one, carrying the shape this file pins, would let
 * the real one be changed underneath while every assertion kept reading the decoy — green, with
 * the defect live. Uniqueness is the half that makes locating a node an assertion at all.
 */
function theOne<T extends ts.Node>(
  root: ts.SourceFile,
  what: string,
  pick: (n: ts.Node) => n is T,
): T {
  const found = nodesOf(root).filter(pick);
  expect(found.map((n) => n.getText(root)), `exactly one ${what}`).toHaveLength(1);
  return found[0]!;
}

/** The `const <name> = …` declaration, so a rule can be asserted to live inside one. */
function declarationOf(root: ts.SourceFile, name: string): ts.VariableDeclaration {
  return theOne(
    root,
    `declaration of \`${name}\``,
    (n): n is ts.VariableDeclaration =>
      ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name,
  );
}

describe("when a periodic check is due", () => {
  it("IS A FULL HOUR, NOT ALMOST ONE — 59 minutes after the last check is not due", () => {
    // A release published while the window stays open reaches it within the hour; a day was
    // long enough for a fix to sit unfetched on every desktop through a whole working day.
    // Both ends, deliberately: the cheapest way to break the promise is an interval that is
    // nearly right.
    expect(CHECK_EVERY_MS, "the feed is asked every hour").toBe(HOUR);
    const r = report({ lastCheckedAt: START });
    expect(checkDue(r, START + 59 * MINUTE, START)).toBe(false);
    expect(checkDue(r, START + CHECK_EVERY_MS - 1, START)).toBe(false);
    expect(checkDue(r, START + CHECK_EVERY_MS, START)).toBe(true);
  });

  it("SURVIVES A SUSPENDED MACHINE, because it compares instants and never counts firings", () => {
    // A laptop shut on Thursday evening and opened on Saturday morning fires no timer in
    // between: every monotonic clock the platforms offer stops with the machine. A cadence
    // built on elapsed ticks would answer "not yet" here and wait another whole day — a person
    // who closes the lid every evening checked every three or four days.
    expect(checkDue(report({ lastCheckedAt: START }), START + 40 * HOUR, START)).toBe(true);
    expect(checkDue(report({ lastCheckedAt: START }), START + 90 * MINUTE, START)).toBe(true);
  });

  it("NEVER PRESSES WHERE A PRESS WOULD INSTALL, or where one is already running", () => {
    // This is the load-bearing half. A press means "check" in some states and "restart into a
    // verified payload" in one — so a cadence that pressed on a schedule without asking would
    // be an updater that installs by itself, which is the one thing this flow refuses to be.
    const waiting = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true });
    expect(checkDue(waiting, START + 10 * CHECK_EVERY_MS, START)).toBe(false);

    const running = report({ state: "checking", canCheck: false });
    expect(checkDue(running, START + 10 * CHECK_EVERY_MS, START)).toBe(false);
  });

  it("THE REFUSED-INSTALL STATE IS CLASSIFIED, on every platform", () => {
    // `canCheck` is TRUE there — a refused install leaves the flow somewhere a press would check
    // from — so the period alone would send this install round the whole loop every twenty-four
    // hours: fetch the release again, verify it, fail the install again, repeat for the life of
    // the install. It is why the predicate is shared with `lineOf` rather than written twice.
    const refused = report({ state: "failed", lastResult: "offered", offered: null });
    expect(installRefused(refused), "the bound's condition, on every platform").toBe(true);
    expect(lineOf(refused)?.failed, "the line's condition").toBe("install");

    // A check that could not reach the feed is not that state at all, for the line or the bound.
    const offline = report({ state: "failed", lastResult: "failed" });
    expect(installRefused(offline)).toBe(false);

    // The TIME rule knows nothing about any of it. Whether to give up is a question about how
    // many attempts have been spent, so it lives in the driver beside the counter that answers
    // it — and the driver allows exactly one more, because the same state is reachable on a
    // repairable machine (a full disk, a read-only mount) where giving up at once would leave a
    // window that never checks again.
    expect(checkDue(refused, START + CHECK_EVERY_MS, START)).toBe(true);
  });

  it("counts from when this window opened when the shell reports no check at all", () => {
    // An older shell, or one whose launch check has not finished. Counting from the moment the
    // window opened is the honest reading of "it has not been checked since then".
    const never = report({ lastCheckedAt: null });
    expect(checkDue(never, START + 59 * MINUTE, START)).toBe(false);
    expect(checkDue(never, START + CHECK_EVERY_MS, START)).toBe(true);
  });
});

describe("which request the schedule makes", () => {
  it("THE SCHEDULE ASKS FOR THE SILENT CHECK, and the press stays the person's", () => {
    /* A SOURCE ASSERTION, and it has to be: both requests are opaque invokes of a command name,
       so nothing this side of the boundary can tell them apart by behaviour. What the difference
       IS lives in the shell — a press is a person asking, so a press that finds nothing raises
       "ohmail is up to date", a press that cannot reach the feed raises an error, and a press
       that finds a release opens the progress window. Right for somebody who just pressed a
       button; wrong every hour forever. Routing this cadence through the press would put a modal
       over a person's mail every hour for as long as the app stayed open and
       current, which is the nag the whole file exists to replace. */
    /* THE SEAM'S DEFAULT, read off the declaration rather than out of the text — a note quoting
       the old seam beside a new one that presses would satisfy a text match while the timer
       pressed, which is the one thing this test exists to prevent. */
    const module = cadenceModule();
    expect(declarationOf(module, "poll").initializer?.getText(module), "the timer's default request")
      .toBe("options.poll ?? updatePoll");

    /* A press comes from the strip or the native menu. The schedule uses the silent poll. */
    expect(callsTo(module, "updatePress"), "one press for each interactive route").toBe(2);
    const menuPress = writesTo(module, "press").find(({ value }) => value.getText(module).startsWith("options.press"));
    expect(menuPress?.value.getText(module)).toBe("options.press ?? (() => updatePress(true))");
    const press = theOne(
      module,
      "offer with something to press",
      (n): n is ts.PropertyAssignment =>
        ts.isPropertyAssignment(n) && ts.isIdentifier(n.name) && n.name.text === "act",
    );
    expect(press.initializer.getText(module)).toBe('() => void updatePress(report.state === "ready").catch(() => {})');
  });
});

describe("what the line says about a report", () => {
  it("READY: a verified payload waiting, named, one press away — greyed while a send waits", () => {
    const ready = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true });
    expect(lineOf(ready)).toMatchObject({ kind: "ready", version: NEXT, key: `ready:${NEXT}` });
    expect(typeof lineOf(ready)?.act).toBe("function");
    // Held by a waiting send, the shell answers no install press; the line still stands.
    expect(lineOf({ ...ready, canInstall: false, held: true })?.kind).toBe("ready");
    // …and a ready a press produced is keyed by that press, so it is said at once.
    expect(lineOf({ ...ready, pressedAt: START })?.key).toBe(`ready:${NEXT}@${START}`);
  });

  it("DOWNLOADING: the release being fetched, with nothing to press", () => {
    const line = lineOf(report({ state: "downloading", offered: NEXT, canCheck: false }));
    expect(line).toMatchObject({ kind: "downloading", version: NEXT });
    expect(line?.act).toBeUndefined();
  });

  it("FAILED: an install that did not go through, on every platform, told apart by the last check", () => {
    // The stage collapses two facts a person would want separated: a check that could not reach
    // the feed and an install that refused are both `failed`. The last CHECK result separates
    // them exactly — every path that ends a check writes its result, and an install writes
    // none, so `failed` beside `offered` can only mean the install itself refused.
    const installFailed = report({ state: "failed", lastResult: "offered", offered: null });
    expect(lineOf(installFailed)).toMatchObject({ kind: "failed", failed: "install", key: "failed:install" });
    // An installer that did not start is the same failure, at once, keyed by its instant.
    const failedStart = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true, notStartedAt: START });
    expect(lineOf(failedStart)).toMatchObject({ kind: "failed", failed: "install", version: NEXT });
    expect(typeof lineOf(failedStart)?.act).toBe("function");
  });

  it("AN AUTOMATIC INSTALL THAT FAILED AT QUIT OR LAUNCH is said, with Retry wherever a press can act", () => {
    const failedAt = START - HOUR;
    const ready = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true, installFailedAt: failedAt });
    expect(lineOf(ready)).toMatchObject({ kind: "failed", failed: "install", key: `failed:install@${failedAt}` });
    expect(typeof lineOf(ready)?.act, "Retry, which goes through the press").toBe("function");
    // At launch, before the release is on offer again, Retry checks.
    expect(typeof lineOf(report({ installFailedAt: failedAt }))?.act).toBe("function");
    // While the release downloads again the same line stands, with nothing to press.
    const fetching = report({ state: "downloading", offered: NEXT, canCheck: false, installFailedAt: failedAt });
    expect(lineOf(fetching)).toMatchObject({ kind: "failed", key: `failed:install@${failedAt}` });
    expect(lineOf(fetching)?.act).toBeUndefined();
    expect(lineOf({ ...ready, canInstall: false, held: true })?.act, "Retry while a send waits").toBeUndefined();
  });

  it("A FAILED CHECK IS SAID ONLY WHEN SOMEBODY PRESSED FOR IT — never for a scheduled one", () => {
    const scheduled = report({ state: "failed", lastResult: "failed" });
    expect(lineOf(scheduled)).toBeNull();
    expect(lineOf({ ...scheduled, pressedAt: START })).toMatchObject({ kind: "failed", failed: "check" });
  });

  it("nothing in flight is nothing to say", () => {
    expect(lineOf(report())).toBeNull();
    expect(lineOf(report({ state: "checking", canCheck: false }))).toBeNull();
  });
});

describe("the cadence, running", () => {
  it("asks the feed ONCE an hour — not before it, and not again within it", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    // A shell that takes the request and never records a check: an older one, or one whose
    // answer to this window is a cached value. The cadence must still ask exactly once an
    // hour, because the alternative — asking at every tick because the stamp never moved —
    // is a check every quarter of an hour wearing an hourly check's name.
    const s = shell(() => report({ lastCheckedAt: START }));
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });

    await run(clock, 30 * MINUTE);
    expect(s.polls, "half an hour in, nothing is owed").toHaveLength(0);

    await run(clock, 30 * MINUTE);
    expect(s.polls, "a release published at launch is asked for within the hour").toHaveLength(1);

    await run(clock, 45 * MINUTE);
    expect(s.polls, "the hour after the request is still that hour").toHaveLength(1);

    await run(clock, 15 * MINUTE);
    expect(s.polls).toHaveLength(2);

    await run(clock, 22 * HOUR);
    expect(s.polls, "a day of an open window asks the feed every hour").toHaveLength(24);
    stop();
  });

  it("A SUSPENDED INTERVAL STILL FIRES, on the first tick after the machine wakes", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const s = shell(() => report({ lastCheckedAt: START }));
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });

    // The machine slept for thirty hours: the wall clock moved, the interval did not run. One
    // tick after it wakes is all it takes, because the decision is arithmetic on two instants.
    clock.at += 30 * HOUR;
    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS);
    expect(s.polls).toHaveLength(1);
    stop();
  });

  it("THE FIRST SIGHT OF A READY PAYLOAD IS ASKED IN THIS WINDOW — then once a day", async () => {
    /* The shell raises no dialog of its own in this build: a native one has no parent on Linux
       and opens on whatever workspace is in front, not over ohmail. The window is the ask. */
    vi.useFakeTimers();
    const clock = { at: START };
    const ready = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true });
    let now = report();
    const s = shell(() => now);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });

    await vi.advanceTimersByTimeAsync(0);
    expect(currentUpdateOffer()).toBeNull();
    now = ready;
    s.tell(ready);
    expect(currentUpdateOffer()?.kind).toBe("ready");
    expect(currentUpdateOffer()?.version).toBe(NEXT);

    // Put away, and quiet for the rest of the day however many transitions arrive.
    resetUpdateStoreForTests();
    s.tell(ready);
    clock.at += 6 * HOUR;
    await vi.advanceTimersByTimeAsync(6 * HOUR);
    expect(currentUpdateOffer()).toBeNull();

    // A day later the payload is still waiting: asked again, once.
    clock.at += UPDATE_PERIOD_MS;
    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS);
    expect(currentUpdateOffer()?.version).toBe(NEXT);
    stop();
  });

  it("A WINDOW THAT OPENS ON A PAYLOAD ALREADY WAITING ASKS AT ONCE, not a quarter hour on", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const ready = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true });
    const s = shell(() => ready);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);
    expect(currentUpdateOffer()?.kind).toBe("ready");
    expect(s.polls, "reading the state is not a check").toEqual([]);
    stop();
  });

  it("A START THAT FAILED IS SAID AT ONCE AND ONCE — and the next failure is said again", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const ready = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true });
    let now = ready;
    const s = shell(() => now);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);

    s.tell(ready);
    expect(currentUpdateOffer()?.kind).toBe("ready");
    // The strip's press, and an installer that did not start: the answer to it is due now.
    clock.at += 5_000;
    now = { ...ready, notStartedAt: clock.at };
    s.tell(now);
    expect(currentUpdateOffer()?.kind).toBe("failed");
    expect(currentUpdateOffer()?.version).toBe(NEXT);

    // Put away, and that failure is not said again.
    resetUpdateStoreForTests();
    s.tell(now);
    expect(currentUpdateOffer()).toBeNull();

    // The press's own fetch, then a second start that failed: a new answer to a new press.
    s.tell(report({ state: "downloading", offered: NEXT, canCheck: false }));
    clock.at += 60_000;
    now = { ...ready, notStartedAt: clock.at };
    s.tell(now);
    expect(currentUpdateOffer()?.kind).toBe("failed");
    stop();
  });

  it("A READY THAT ANSWERS A PRESS IS ASKED AT ONCE — after a refused install, and after Later", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const ready = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true, lastResult: "offered" });
    let now = report();
    const s = shell(() => now);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);
    s.tell(ready);
    expect(currentUpdateOffer()?.kind).toBe("ready");

    // Restart is refused; the failure dialog's Try again checks, fetches and is ready again.
    resetUpdateStoreForTests();
    clock.at += 60_000;
    s.tell(report({ state: "failed", lastResult: "offered" }));
    const press = clock.at;
    s.tell(report({ state: "checking", canCheck: false, pressedAt: press }));
    s.tell(report({ state: "downloading", offered: NEXT, canCheck: false, pressedAt: press }));
    now = { ...ready, pressedAt: press };
    s.tell(now);
    expect(currentUpdateOffer()?.kind, "the retry somebody pressed ended in silence").toBe("ready");
    expect(currentUpdateOffer()?.version).toBe(NEXT);

    // Later: that press's ready is not said again.
    resetUpdateStoreForTests();
    s.tell(now);
    expect(currentUpdateOffer()).toBeNull();
    stop();
  });

  it("…and a menu check the same day as a Later is asked, while a scheduled one stays quiet", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const ready = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true, lastResult: "offered" });
    const s = shell(() => null);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);
    s.tell(ready);
    expect(currentUpdateOffer()?.kind).toBe("ready");
    resetUpdateStoreForTests();

    // A cycle nobody pressed for, the same day: the daily rule holds.
    clock.at += HOUR;
    s.tell(ready);
    expect(currentUpdateOffer()).toBeNull();

    // A press of Check for Updates that ends ready: asked now.
    clock.at += HOUR;
    s.tell({ ...ready, pressedAt: clock.at });
    expect(currentUpdateOffer()?.kind).toBe("ready");
    stop();
  });

  it("ONCE A DAY SURVIVES QUITTING THE APP — a relaunch is not a fresh licence to ask", async () => {
    // Somebody who restarts the app four times in an afternoon must not meet the same sentence
    // four times. The memory is on the device, so it outlives the process.
    vi.useFakeTimers();
    const clock = { at: START };
    const ready = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true });
    const s = shell(() => ready);

    const first = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS);
    expect(currentUpdateOffer()?.version, "the first run asks").toBe(NEXT);
    first();
    resetUpdateStoreForTests();

    clock.at += 6 * HOUR;
    const second = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS);
    expect(currentUpdateOffer(), "same day, second run — nothing to add").toBeNull();
    second();

    clock.at += 19 * HOUR;
    const third = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS);
    expect(currentUpdateOffer()?.version).toBe(NEXT);
    third();
  });

  it("AN INSTALL THAT KEEPS REFUSING IS TOLD ONCE AND THEN LEFT ALONE — no daily re-download", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const s = shell(() => report({ state: "failed", lastResult: "offered", offered: null }));
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });

    await run(clock, POLL_EVERY_MS);
    expect(currentUpdateOffer()?.failed, "the line says it once").toBe("install");

    // ONE more attempt, a period later, and never again. The retry is for the machines this state
    // is also reachable on and CAN be repaired while the app is open — a full disk since freed,
    // a mount since made writable. After it, the window stops: every further check would fetch
    // the whole release again and raise a native install dialog over somebody's mail, for an
    // install that will refuse it every time.
    await run(clock, CHECK_EVERY_MS);
    expect(s.polls, "one retry, spent").toHaveLength(1);

    await run(clock, 7 * CHECK_EVERY_MS);
    expect(s.polls, "a week later, still one — the window has given up on its own").toHaveLength(1);
    stop();
  });

  it("…AND THE BOUND SURVIVES THE STATES THE CHECK ITSELF PRODUCES", async () => {
    /* THE TEST THE FIRST VERSION OF THIS BOUND WOULD HAVE PASSED WHILE BEING USELESS. A counter
       reset on any report that is not a refused install resets on every cycle it is meant to be
       counting, because the request it bounds is precisely what moves the report along: the check
       starts, the flow goes checking → downloading → ready, and only then does an install refuse
       again. Holding `read()` at one constant refused report never exercises that. This walks the
       real ladder, twice, and the bound has to survive it. */
    vi.useFakeTimers();
    const clock = { at: START };
    const REFUSED = report({ state: "failed", lastResult: "offered", offered: null });
    let now = REFUSED;
    const s = shell(() => now);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });

    await run(clock, CHECK_EVERY_MS);
    expect(s.polls, "the one retry").toHaveLength(1);

    // …and the cycle that retry starts, exactly as the shell drives it.
    for (const stage of [
      report({ state: "checking", canCheck: false }),
      report({ state: "downloading", offered: NEXT, canCheck: false }),
      report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true }),
    ]) {
      now = stage;
      await run(clock, POLL_EVERY_MS);
    }
    // The person presses Restart, the install refuses again, and seven periods go by.
    now = REFUSED;
    await run(clock, 7 * CHECK_EVERY_MS);
    expect(s.polls, "the allowance was spent, and the ladder did not hand it back").toHaveLength(1);
    stop();
  });

  it("…AND IT LETS GO ONCE A CYCLE HAS ENDED SOMEWHERE ELSE", async () => {
    /* THE ONE THING THAT ENDS THE EPISODE: the release this window kept failing on stops being
       offered. Withdrawn, or refused by the version guard — both end a check at `idle`, and once
       the flow has left `idle` a completed check finding nothing is the only way back to it. A
       latch that did not clear even there would leave a window refusing to look for releases it
       had never had any trouble with. What does NOT end it is a failed check; the case below
       says why. */
    vi.useFakeTimers();
    const clock = { at: START };
    let now = report({ state: "failed", lastResult: "offered", offered: null });
    const s = shell(() => now);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });

    await run(clock, CHECK_EVERY_MS);
    expect(s.polls, "the one retry").toHaveLength(1);
    await run(clock, CHECK_EVERY_MS);
    expect(s.polls, "spent").toHaveLength(1);

    // The retry's own cycle ended with no install to refuse — the release was withdrawn.
    now = report({ state: "idle", lastResult: "upToDate", lastCheckedAt: clock.at });
    await run(clock, POLL_EVERY_MS);
    now = report({ lastCheckedAt: null });
    await run(clock, CHECK_EVERY_MS);
    expect(s.polls, "the episode is over, so the day is the only rule again").toHaveLength(2);
    stop();
  });

  it("…and a FAILED check does not hand the allowance back, because it cannot be told apart", async () => {
    /* THE ONE AMBIGUOUS REPORT, and the reason the clearing rule names `idle` alone. A check that
       could not reach the feed and a DOWNLOAD that died inside a cycle heading straight back to
       the same refused install both land on `failed` with `failed` as the last check's result;
       the report carries nothing that separates them. Read as recovery, a package-managed copy on
       flaky wifi gets a fresh retry — and so a fresh install dialog — every couple of days, for
       ever. Read as "still refused", the cost falls on the rarer person whose install failed once
       and whose retry then could not reach the feed, and it ends when they restart or press Check
       now. The certain harm is the one worth refusing. */
    vi.useFakeTimers();
    const clock = { at: START };
    let now = report({ state: "failed", lastResult: "offered", offered: null });
    const s = shell(() => now);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });

    await run(clock, CHECK_EVERY_MS);
    expect(s.polls, "the one retry").toHaveLength(1);

    // The retry's own download died. Same stage, same last result as a feed nobody could reach.
    now = report({ state: "failed", lastResult: "failed" });
    await run(clock, 7 * CHECK_EVERY_MS);
    expect(s.polls, "a week of it, and the allowance stays spent").toHaveLength(1);
    stop();
  });

  it("…and the subscription feeds the same observation the poll does", async () => {
    /* THE POLL IS A QUARTER-HOUR SAMPLE OF A STATE MACHINE THAT MOVES ON EVENTS. The failure
       dialog offers "Try again"; somebody presses it, and the flow leaves `failed` for `checking`
       long before any tick looks. With the clear rule above, a sample-only latch still reaches
       the right answer — every path out of a refusal either returns to it (the tick sees it) or
       settles somewhere else (the episode is genuinely over) — so this is promptness rather than
       correctness, and it is asserted as what it is: ONE observation, two feeders. A second copy
       of the rule in the listener is what this exists to prevent.

       A source assertion, like the one for which request the schedule makes, and for the same
       reason: nothing rendered can tell "the listener updated the latch" from "the next tick
       did". */
    const module = cadenceModule();

    /* ONE PLACE DECIDES WHAT A REPORT MEANS FOR THE LATCH, and each of the three questions a
       weaker version of this got wrong is asked separately.
        · WHERE: every write but the declaration's own is inside `note`.
        · WHAT: the declaration starts it cleared, and the two writes inside `note` are one `true`
          and one `false`. Counting writes alone is not enough — `note` legitimately holds two —
          and neither is counting the pair, since a bad merge five lines wide can swap them.
        · WHICH BRANCH: the `true` sits under the refusal test and the `false` under the settled
          test, so the inversion that reads correctly and behaves backwards has nowhere to hide.
       The VALUES are matched as boolean-literal NODES, which is deliberately narrow: a clear
       written as some other expression that happens to be falsy would fail this. That is the
       point — these two writes are a shape a reader should be able to see at a glance, and a
       guard that accepted any falsy expression would accept the thing it exists to notice. */
    const note = declarationOf(module, "note");
    const writes = writesTo(module, "installWasRefused");
    const declared = declarationOf(module, "installWasRefused");
    expect(declared.initializer?.kind, "the latch starts cleared")
      .toBe(ts.SyntaxKind.FalseKeyword);

    const inside = writes.filter((w) => w.at !== declared);
    expect(inside, "the latch is written twice inside `note`, and nowhere else").toHaveLength(2);
    for (const write of inside) {
      expect(
        contains(module, note, write.at),
        `the latch is written outside \`note\`: ${write.at.getText(module)}`,
      ).toBe(true);
    }

    const set = branchOn(module, note, "a refused install", callTo("installRefused"));
    const clear = branchOn(module, note, "a settled report", comparedTo("idle"));
    const under = (kind: ts.SyntaxKind, branch: ts.IfStatement) =>
      inside.filter((w) => w.value.kind === kind && contains(module, branch, w.at));
    expect(under(ts.SyntaxKind.TrueKeyword, set), "SET, under the refusal test").toHaveLength(1);
    expect(under(ts.SyntaxKind.FalseKeyword, clear), "CLEARED, under the settled test")
      .toHaveLength(1);

    /* …AND THE ALLOWANCE IS RESET BESIDE THE CLEAR. It is one line below the write and its
       absence is invisible to everything above: the latch clears, the count does not, and the
       next refusal is given up on before it has had its retry. The behaviour is covered by
       "A SECOND EPISODE GETS ITS OWN RETRY"; this pins the shape so the two cannot drift. */
    expect(
      writesTo(module, "checksSinceRefusal").filter(
        (w) => w.value.kind === ts.SyntaxKind.NumericLiteral && contains(module, clear, w.at),
      ),
      "the allowance is reset where the latch is cleared",
    ).toHaveLength(1);

    /* …and both feeders go through it. The CALL is counted, so the count is indifferent to how a
       third one might be written — spacing, a `void`, an arrow body, a renamed argument. The
       declaration is not a call and does not count. */
    expect(callsTo(module, "note"), "the poll and the subscription, and no third").toBe(2);
  });

  it("A SECOND EPISODE GETS ITS OWN RETRY — the allowance resets with the latch", async () => {
    /* The allowance is a fact about ONE refusal, not about the window. Somebody whose install
       refuses, whose retry is spent, and whose release is then withdrawn has had their episode
       end; when a later release refuses in turn, that is a new problem and the promise of one
       retry is owed again. Leaving the count behind when the latch clears would give the second
       episode nothing — and it is one line below the clear, so nothing above notices its
       absence. */
    vi.useFakeTimers();
    const clock = { at: START };
    let now = report({ state: "failed", lastResult: "offered", offered: null });
    const s = shell(() => now);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });

    await run(clock, CHECK_EVERY_MS);
    expect(s.polls, "the first episode's retry").toHaveLength(1);
    await run(clock, CHECK_EVERY_MS);
    expect(s.polls, "…spent").toHaveLength(1);

    // The release is withdrawn: a check completes with nothing to install, and the episode ends.
    now = report({ state: "idle", lastResult: "upToDate", lastCheckedAt: clock.at });
    await run(clock, POLL_EVERY_MS);

    // A later release, and its install refuses too. A new episode, owed its own retry.
    now = report({ state: "failed", lastResult: "offered", offered: null });
    await run(clock, CHECK_EVERY_MS);
    expect(s.polls, "the second episode's retry").toHaveLength(2);
    await run(clock, 7 * CHECK_EVERY_MS);
    expect(s.polls, "…and then it gives up too").toHaveLength(2);
    stop();
  });

  it("…and the bound holds while the line stands — a daily re-download is a nag anywhere", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const s = shell(() => report({ state: "failed", lastResult: "offered", offered: null }));
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);

    expect(currentUpdateOffer()?.failed, "the failed install is said").toBe("install");
    await run(clock, 7 * CHECK_EVERY_MS);
    expect(s.polls).toHaveLength(1);
    stop();
  });

  it("A REFUSED REQUEST IS RETRIED AT ONCE — a few times, then the period applies again", async () => {
    // An older shell, or a grant that dropped the command. Stamping the attempt before it landed
    // would spend the whole period on a request that never reached the shell — a period of not
    // checking, on precisely the build where the command is unreliable. But the refusal this
    // will actually meet is PERMANENT for the life of the window, and nothing that could arrive
    // would stop the retries, so they are counted: a few quick ones, then once a period.
    vi.useFakeTimers();
    const clock = { at: START };
    let refuse = true;
    let tried = 0;
    const stop = startUpdateCadence({
      now: () => clock.at,
      read: async () => report({ lastCheckedAt: null }),
      poll: async () => {
        tried += 1;
        if (refuse) throw new Error("no such command");
      },
      listen: async () => () => {},
    });

    await run(clock, CHECK_EVERY_MS);
    expect(tried, "one refused attempt, at the first tick a period after arming").toBe(1);

    await run(clock, POLL_EVERY_MS);
    expect(tried, "and again on the very next poll, not tomorrow").toBe(2);

    await run(clock, POLL_EVERY_MS);
    expect(tried, "the third spends the allowance").toBe(REQUEST_RETRIES);
    await run(clock, CHECK_EVERY_MS - POLL_EVERY_MS);
    expect(tried, "…and the period applies again rather than a call every quarter hour for ever")
      .toBe(REQUEST_RETRIES);

    // Once one lands, the counter clears and the period is the only rule left.
    refuse = false;
    await run(clock, POLL_EVERY_MS);
    expect(tried).toBe(REQUEST_RETRIES + 1);
    await run(clock, CHECK_EVERY_MS - POLL_EVERY_MS);
    expect(tried, "a request that landed spends the period").toBe(REQUEST_RETRIES + 1);
    stop();
  });

  it("A REQUEST THE SHELL NEVER TOOK SPENDS NOTHING — neither the day nor the install retry", async () => {
    // Both counters are advanced where the request LANDED. A build whose window lacks the
    // command would otherwise give up its one install retry having made no check at all, and
    // would spend a period it never used.
    vi.useFakeTimers();
    const clock = { at: START };
    let refuse = true;
    let tried = 0;
    const stop = startUpdateCadence({
      now: () => clock.at,
      read: async () => report({ state: "failed", lastResult: "offered", offered: null }),
      poll: async () => {
        tried += 1;
        if (refuse) throw new Error("no such command");
      },
      listen: async () => () => {},
    });

    await run(clock, CHECK_EVERY_MS);
    expect(tried, "refused, so nothing is spent").toBe(1);

    // The command starts working — an unreachable case in practice, and exactly the one that
    // shows the allowance was still there to be spent.
    refuse = false;
    await run(clock, POLL_EVERY_MS);
    expect(tried, "the retry the refusals had not consumed").toBe(2);
    await run(clock, 7 * CHECK_EVERY_MS);
    expect(tried, "…and now it is spent").toBe(2);
    stop();
  });

  it("…and a part-spent run of refusals is not carried into a later period", async () => {
    // Two refusals in one period, then the period stops being due — the person pressed Check now
    // in Settings and the shell recorded a fresh stamp. Carrying the count forward would give the
    // next period one attempt instead of the three the constant documents.
    vi.useFakeTimers();
    const clock = { at: START };
    let stamp: number | null = null;
    let tried = 0;
    const stop = startUpdateCadence({
      now: () => clock.at,
      read: async () => report({ lastCheckedAt: stamp }),
      poll: async () => {
        tried += 1;
        throw new Error("no such command");
      },
      listen: async () => () => {},
    });

    await run(clock, CHECK_EVERY_MS);
    await run(clock, POLL_EVERY_MS);
    expect(tried, "two refusals, one short of the allowance").toBe(2);

    // Somebody checks by hand; the shell records it, so nothing is due for a period.
    stamp = clock.at;
    await run(clock, CHECK_EVERY_MS - POLL_EVERY_MS);
    expect(tried, "nothing was due, so nothing was tried").toBe(2);

    /* Exactly three polls' worth of time, so the count is unambiguous: a fresh allowance spends
       three attempts here, a carried-over one spends a single attempt and then stamps the period. */
    stamp = null;
    await run(clock, REQUEST_RETRIES * POLL_EVERY_MS);
    expect(tried, "a fresh allowance, not the remainder of an old one")
      .toBe(2 + REQUEST_RETRIES);
    stop();
  });

  it("shows a pressed download failure immediately after a scheduled failure", async () => {
    vi.useFakeTimers();
    const failed = report({ state: "failed", lastResult: "failed", downloadFailed: true, lastCheckedAt: START, autoInstall: true });
    const s = shell(() => failed);
    const stop = startUpdateCadence({ ...s.options, now: () => START });
    await vi.advanceTimersByTimeAsync(0);
    expect(currentUpdateOffer()?.failed).toBe("download");
    putUpdateAway();
    expect(currentUpdateOffer()).toBeNull();
    s.tell({ ...failed, pressedAt: START });
    expect(currentUpdateOffer()?.failed).toBe("download");
    stop();
  });

  it("A SCHEDULED DOWNLOAD THAT KEEPS FAILING IS ONE LINE AND ONE DOWNLOAD A DAY, not one an hour", async () => {
    /* With installs automatic a scheduled check downloads the release. Every check that fails to download stamps
       a fresh check instant, so a line keyed by that instant would be new every hour, and the next scheduled check
       would fetch the whole release again: 24 downloads a day for every desktop while a release is broken. A press
       still retries at once (the line's Retry). */
    vi.useFakeTimers();
    const clock = { at: START };
    let stamp = START;
    let downloads = 0;
    const failing = () =>
      report({ state: "failed", lastResult: "failed", downloadFailed: true, pressedAt: null, lastCheckedAt: stamp, autoInstall: true });
    let lines = 0;
    const stop = startUpdateCadence({
      now: () => clock.at,
      read: async () => failing(),
      poll: async () => {
        downloads += 1;
        stamp = clock.at;
      },
      listen: async () => () => {},
    });
    const count = (): void => {
      if (currentUpdateOffer()?.failed !== "download") return;
      lines += 1;
      expect(typeof currentUpdateOffer()?.act, "Retry stays one press away").toBe("function");
      putUpdateAway();
    };
    for (let left = 24 * HOUR - POLL_EVERY_MS; left > 0; left -= POLL_EVERY_MS) {
      await run(clock, POLL_EVERY_MS);
      count();
    }
    expect(downloads, "no scheduled download inside the day").toBeLessThanOrEqual(1);
    expect(lines, "one line inside the day").toBe(1);
    for (let left = 24 * HOUR; left > 0; left -= POLL_EVERY_MS) {
      await run(clock, POLL_EVERY_MS);
      count();
    }
    expect(downloads, "the next day, one more").toBeLessThanOrEqual(2);
    expect(lines).toBe(2);
    stop();
  });

  it("AN OFFER STANDS THROUGH A SCHEDULED CHECK, whether the check finds it again or does not reach the feed", async () => {
    /* With installs on Ask a release on offer stays `available`; each hourly check moves the report through
       `checking` and back. Withdrawing the line for the check would make it blink every hour, and a check that
       could not reach the feed would hide the offer until the next good one. */
    vi.useFakeTimers();
    const clock = { at: START };
    const offered = report({ state: "available", offered: NEXT, canCheck: true, lastCheckedAt: START, autoInstall: false });
    const seen: (string | null)[] = [];
    let ends = report({ state: "failed", lastResult: "failed", pressedAt: null, canCheck: true });
    let push: ((r: UpdateReport) => void) | null = null;
    const stop = startUpdateCadence({
      now: () => clock.at,
      read: async () => offered,
      poll: async () => {
        push?.(report({ state: "checking", offered: NEXT, canCheck: false, pressedAt: null }));
        seen.push(currentUpdateOffer()?.kind ?? null);
        push?.(ends);
        seen.push(currentUpdateOffer()?.kind ?? null);
        push?.(offered);
      },
      listen: async (show) => {
        push = show;
        return () => {
          push = null;
        };
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(currentUpdateOffer()?.kind).toBe("available");
    await run(clock, CHECK_EVERY_MS);
    ends = offered;
    await run(clock, CHECK_EVERY_MS);
    expect(seen).toEqual(["available", "available", "available", "available"]);
    stop();
  });

  it("withdraws a standing line once there is nothing to install", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    let now = report({ state: "failed", lastResult: "offered", offered: null });
    const s = shell(() => now);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });

    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS);
    expect(currentUpdateOffer()?.failed).toBe("install");

    now = report();
    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS);
    expect(currentUpdateOffer()).toBeNull();
    stop();
  });

  it("A SERVER'S ANSWER STANDS WHEN THE REPORT HAS NO LINE: it is not the report's to withdraw; a line the report has replaces it", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    let now = report();
    const s = shell(() => now);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS);

    for (const kind of ["tooOld", "serverUpdating"] as const) {
      announceUpdate({ kind, key: `answer:${kind}`, ...(kind === "tooOld" ? { verb: "update" as const, act: () => {} } : {}) });
      // Reports with nothing to say, polled and pushed: the answer is still standing.
      await vi.advanceTimersByTimeAsync(POLL_EVERY_MS * 2);
      s.tell(report());
      expect(currentUpdateOffer()?.kind, `${kind} was withdrawn by a report with no line`).toBe(kind);
    }

    // The sign-in screen uses this remedy until the new release starts downloading.
    announceUpdate({ kind: "tooOld", key: "answer:tooOld", verb: "update", act: () => {} });
    s.tell(report({ state: "available", offered: NEXT, lastResult: "offered" }));
    expect(currentUpdateOffer()?.kind).toBe("tooOld");

    now = report({ state: "ready", offered: NEXT, canInstall: true, lastResult: "offered" });
    await vi.advanceTimersByTimeAsync(POLL_EVERY_MS);
    expect(currentUpdateOffer()?.kind).toBe("ready");
    stop();
  });

  it("A SEND THAT WAITS HOLDS EVERY INSTALL: the shell is told at once, each minute, and at the end", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const said: boolean[] = [];
    const s = shell(() => report());
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at, hold: async (waits) => void said.push(waits) });

    setSendWaits(true);
    expect(said, "told at once").toEqual([true]);
    await vi.advanceTimersByTimeAsync(HOLD_RENEW_MS);
    await vi.advanceTimersByTimeAsync(HOLD_RENEW_MS);
    expect(said, "renewed each minute, inside the shell's two").toEqual([true, true, true]);
    setSendWaits(false);
    await vi.advanceTimersByTimeAsync(5 * HOLD_RENEW_MS);
    expect(said, "let go when the send is gone, and not renewed after").toEqual([true, true, true, false]);
    stop();
    setSendWaits(true);
    expect(said, "a stopped cadence tells nothing").toHaveLength(4);
  });

  it("A DRAFT'S FILES HOLD EVERY INSTALL TOO, and a send beside them is still one hold", async () => {
    vi.useFakeTimers();
    const said: boolean[] = [];
    const s = shell(() => report());
    const stop = startUpdateCadence({ ...s.options, hold: async (waits) => void said.push(waits) });

    const release = holdFilesForRestart();
    expect(said, "told at once").toEqual([true]);
    setSendWaits(true);
    release();
    expect(said, "the hold moved from the files to the send without a gap").toEqual([true]);
    setSendWaits(false);
    expect(said).toEqual([true, false]);
    stop();
  });

  it("A FAILED AUTOMATIC INSTALL IS SAID AT LAUNCH, and stands while the release downloads again", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const failedAt = START - HOUR;
    const s = shell(() => report({ installFailedAt: failedAt }));
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);
    expect(currentUpdateOffer()).toMatchObject({ kind: "failed", failed: "install" });

    s.tell(report({ state: "checking", canCheck: false, installFailedAt: failedAt }));
    s.tell(report({ state: "downloading", offered: NEXT, canCheck: false, installFailedAt: failedAt }));
    expect(currentUpdateOffer()?.failed, "the download took the failure off the line").toBe("install");
    s.tell(report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true, installFailedAt: failedAt }));
    expect(currentUpdateOffer()?.failed, "the release, ready again, hid its failure").toBe("install");
    expect(typeof currentUpdateOffer()?.act).toBe("function");
    stop();
  });

  it("A HOLD THE SHELL CANNOT TAKE CHANGES NOTHING — an older shell without the verb", async () => {
    vi.useFakeTimers();
    const s = shell(() => report());
    const stop = startUpdateCadence({ ...s.options, hold: async () => { throw new Error("no such command"); } });
    setSendWaits(true);
    await vi.advanceTimersByTimeAsync(HOLD_RENEW_MS);
    setSendWaits(false);
    stop();
  });

  it("LATER, WITH INSTALLS AUTOMATIC, HIDES THE LINE UNTIL THE NEXT LAUNCH — however long this one runs", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const ready = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true, autoInstall: true, installsOnQuit: true });
    const s = shell(() => ready);
    const first = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);
    expect(currentUpdateOffer()?.kind).toBe("ready");

    putUpdateAway();
    await run(clock, 3 * CHECK_EVERY_MS);
    s.tell(ready);
    expect(currentUpdateOffer(), "a day is no licence to ask again in this run").toBeNull();
    first();

    // The next launch is a fresh window: nothing put away, and the line stands again.
    resetUpdateStoreForTests();
    const second = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);
    expect(currentUpdateOffer()?.kind).toBe("ready");
    second();
  });

  it("…AND WITH THE SWITCH OFF, LATER IS TODAY'S RULE: asked again a day on, in the same run", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const ready = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true, autoInstall: false });
    const s = shell(() => ready);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);
    expect(currentUpdateOffer()?.kind).toBe("ready");

    clock.at += 25 * HOUR;
    putUpdateAway();
    s.tell(ready);
    expect(currentUpdateOffer(), "Later starts the wait even on an old notice").toBeNull();
    clock.at += 6 * HOUR;
    s.tell(ready);
    expect(currentUpdateOffer(), "the same day").toBeNull();
    clock.at += UPDATE_PERIOD_MS;
    s.tell(ready);
    expect(currentUpdateOffer()?.kind, "a day on").toBe("ready");
    stop();
  });

  it.each([
    ["a release nothing fetches by itself", { state: "available", autoInstall: false }],
    ["one that goes in only with a permission", { state: "ready", canInstall: true, autoInstall: true, autoInstallsAt: "restart" }],
  ] as const)("LATER ON %s holds for a day, however long the window stays open", async (_, offer) => {
    vi.useFakeTimers();
    const clock = { at: START };
    const standing = report({ offered: NEXT, canCheck: false, ...offer });
    const s = shell(() => standing);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);
    for (const _day of [1, 2]) {
      expect(currentUpdateOffer()?.kind).toBe(offer.state);
      putUpdateAway();
      clock.at += UPDATE_PERIOD_MS - HOUR;
      s.tell(standing);
      expect(currentUpdateOffer(), "the same day").toBeNull();
      clock.at += 2 * HOUR;
      s.tell(standing);
    }
    expect(currentUpdateOffer()?.kind, "a day on").toBe(offer.state);
    stop();
  });

  it.each([
    ["a release nothing fetches by itself", { state: "available", autoInstall: false }],
    ["one that goes in only with a permission", { state: "ready", canInstall: true, autoInstall: true, autoInstallsAt: "restart" }],
  ] as const)("A RELAUNCH THE SAME DAY keeps %s put away, and a different release still speaks", async (_, offer) => {
    vi.useFakeTimers();
    const clock = { at: START };
    const standing = report({ offered: NEXT, canCheck: false, ...offer });
    const s = shell(() => standing);
    const first = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);
    expect(currentUpdateOffer()?.kind).toBe(offer.state);

    putUpdateAway();
    expect(currentUpdateOffer()).toBeNull();
    first();
    // The next launch: the jar keeps the dismissal stamp, the run keeps nothing.
    resetUpdateStoreForTests();
    clock.at += HOUR;
    const second = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);
    expect(currentUpdateOffer(), "the day's Later survives the relaunch").toBeNull();

    // A different release is a different key: it stands through the quiet day.
    s.tell(report({ ...standing, offered: "0.15.2" }));
    expect(currentUpdateOffer()?.version, "another release still speaks").toBe("0.15.2");

    clock.at += UPDATE_PERIOD_MS - HOUR;
    s.tell(standing);
    expect(currentUpdateOffer()?.kind, "a day on the stamp").toBe(offer.state);
    second();
  });

  it("A STANDING LINE IS REFRESHED, NOT RE-ASKED: a send beginning greys it even after the day's ask", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const ready = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true });
    const s = shell(() => ready);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    await vi.advanceTimersByTimeAsync(0);
    const asked = currentUpdateOffer();
    expect(asked?.kind).toBe("ready");

    s.tell({ ...ready, canInstall: false, held: true });
    expect(currentUpdateOffer(), "the held line was withdrawn by the day's memory").not.toBeNull();
    expect(currentUpdateOffer(), "the line was not refreshed").not.toBe(asked);
    // …and the download that begins after it stands.
    s.tell(report({ state: "downloading", offered: "0.15.2", canCheck: false }));
    expect(currentUpdateOffer()?.kind).toBe("downloading");
    stop();
  });

  it("knows the version the shell runs from the first report", async () => {
    const s = shell(() => report());
    const stop = startUpdateCadence({ ...s.options });
    await Promise.resolve();
    await Promise.resolve();
    expect(currentVersion()).toBe(VERSION);
    stop();
  });

  it("is inert where the shell answers nothing — a build whose window holds no update command", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const s = shell(() => null);
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    clock.at += 3 * CHECK_EVERY_MS;
    await vi.advanceTimersByTimeAsync(3 * CHECK_EVERY_MS);
    expect(s.polls).toEqual([]);
    expect(currentUpdateOffer()).toBeNull();
    stop();
  });

  it("STOPS when it is stopped", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    const s = shell(() => report({ lastCheckedAt: START }));
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    stop();
    clock.at += 3 * CHECK_EVERY_MS;
    await vi.advanceTimersByTimeAsync(3 * CHECK_EVERY_MS);
    expect(s.polls).toEqual([]);
    s.ask();
    await vi.advanceTimersByTimeAsync(RESTART_FLUSH_MS);
    expect(s.presses, "a stopped cadence answered the menu").toEqual([]);
  });

  /**
   * AN INSTALL SOMETHING ELSE UPDATES IS NEVER ASKED ABOUT, AND NEVER ASKS.
   *
   * A `.deb`, an `.rpm` or a Flatpak cannot replace its own files, so the shell does not reach the
   * feed on those copies at all and answers `canCheck: false` for the life of the process. Two
   * things follow, and both are what this cadence is for: it presses NOTHING — no request every
   * quarter hour, no daily one either — and it says nothing, because there is no offer. The
   * sentence such a copy needs is a fact about the install rather than about a release, and the
   * settings pane says it (`desktop-update-pane.test.tsx`).
   *
   * Driven for a week of wall clock, which is the window this cadence's whole design is about.
   */
  it("never asks, and never speaks, on a copy the shell will not check for", async () => {
    vi.useFakeTimers();
    const clock = { at: START };
    for (const installKind of ["deb", "rpm", "linuxPackage", "flatpak", "unpackaged"] as const) {
      const managed = report({
        installKind,
        canCheck: false,
        canInstall: false,
        lastCheckedAt: null,
        lastResult: "never",
      });
      expect(checkDue(managed, clock.at + 7 * 24 * HOUR, START)).toBe(false);
      expect(lineOf(managed)).toBeNull();

      const s = shell(() => managed);
      const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
      clock.at += 7 * 24 * HOUR;
      await vi.advanceTimersByTimeAsync(7 * 24 * HOUR);
      expect(s.polls, `${installKind}: the window asked the feed anyway`).toEqual([]);
      expect(currentUpdateOffer(), `${installKind}: a line was raised`).toBeNull();
      stop();
      resetUpdateStoreForTests();
    }

    // THE POSITIVE CONTROL. The same week, the same clock, on an AppImage: the cadence does ask.
    // The stamp is PINNED at the instant the cadence is armed rather than read from the moving
    // clock — a shell that answers "checked just now" at every tick is never due, and the control
    // would then pass for the same reason the case above does.
    const armed = clock.at;
    const s = shell(() => report({ installKind: "appimage", lastCheckedAt: armed }));
    const stop = startUpdateCadence({ ...s.options, now: () => clock.at });
    clock.at += 7 * 24 * HOUR;
    await vi.advanceTimersByTimeAsync(7 * 24 * HOUR);
    expect(s.polls.length, "the AppImage stopped being asked about too").toBeGreaterThan(0);
    stop();
  });
});

describe("the menu's Restart, answered by this window", () => {
  const ready = report({ state: "ready", offered: NEXT, canCheck: false, canInstall: true });

  it("WRITES THE OPEN EDITOR BEFORE IT PRESSES", async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const s = shell(() => ready);
    holdForRestart(async () => void order.push("saved"));
    const stop = startUpdateCadence({ ...s.options, press: async () => void order.push("pressed") });
    await vi.advanceTimersByTimeAsync(0);
    s.ask();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["saved", "pressed"]);
    stop();
  });

  it("presses nothing while a send waits", async () => {
    vi.useFakeTimers();
    const s = shell(() => ({ ...ready, canInstall: false, held: true }));
    const stop = startUpdateCadence({ ...s.options });
    await vi.advanceTimersByTimeAsync(0);
    s.ask();
    await vi.advanceTimersByTimeAsync(RESTART_FLUSH_MS);
    expect(s.presses).toEqual([]);
    stop();
  });

  it("a second ask while the first is answered still presses once", async () => {
    vi.useFakeTimers();
    const saves: Array<() => void> = [];
    const s = shell(() => ready);
    holdForRestart(() => new Promise<void>((done) => saves.push(done)));
    const stop = startUpdateCadence({ ...s.options });
    await vi.advanceTimersByTimeAsync(0);
    s.ask();
    await vi.advanceTimersByTimeAsync(0);
    s.ask();
    await vi.advanceTimersByTimeAsync(0);
    expect(saves, "the second ask saved again").toHaveLength(1);
    saves[0]!();
    await vi.advanceTimersByTimeAsync(RESTART_FLUSH_MS);
    expect(s.presses).toEqual([0]);
    stop();
  });

  it("a save that never settles holds the press for RESTART_FLUSH_MS, no longer", async () => {
    vi.useFakeTimers();
    const s = shell(() => ready);
    holdForRestart(() => new Promise<void>(() => {}));
    const stop = startUpdateCadence({ ...s.options });
    await vi.advanceTimersByTimeAsync(0);
    s.ask();
    await vi.advanceTimersByTimeAsync(RESTART_FLUSH_MS - 1);
    expect(s.presses).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.presses).toEqual([0]);
    stop();
  });

  it("A LATE ANSWER AFTER THE SHELL'S OWN ATTEMPT presses nothing", async () => {
    vi.useFakeTimers();
    let now = ready;
    const s = shell(() => now);
    // The shell's bound ran out during the save, and its installer did not start.
    holdForRestart(async () => void (now = { ...ready, notStartedAt: START }));
    const stop = startUpdateCadence({ ...s.options });
    await vi.advanceTimersByTimeAsync(0);
    s.ask();
    await vi.advanceTimersByTimeAsync(RESTART_FLUSH_MS);
    expect(s.presses).toEqual([]);
    stop();
  });

  it("listens on the shell's event and presses update_press after the save", async () => {
    vi.useFakeTimers();
    const calls: Array<{ command: string; event?: unknown }> = [];
    const callbacks: Array<(payload: unknown) => void> = [];
    const host = globalThis as { __TAURI_INTERNALS__?: unknown };
    host.__TAURI_INTERNALS__ = {
      invoke: async (command: string, payload?: { event?: unknown; handler?: number }) => {
        calls.push({ command, event: payload?.event });
      },
      transformCallback: (callback: (payload: unknown) => void) => callbacks.push(callback) - 1,
    };
    try {
      const order: string[] = [];
      holdForRestart(async () => void order.push(`saved after ${calls.length} calls`));
      const stop = startUpdateCadence({
        read: async () => ready,
        poll: async () => {},
        listen: async () => () => {},
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual([{ command: "plugin:event|listen", event: "updater://restart-asked" }]);
      callbacks[0]!(null);
      await vi.advanceTimersByTimeAsync(0);
      expect(order).toEqual(["saved after 1 calls"]);
      expect(calls.map((c) => c.command)).toEqual(["plugin:event|listen", "update_press"]);
      stop();
    } finally {
      delete host.__TAURI_INTERNALS__;
    }
  });
});

describe("a quit or a close, answered by this window", () => {
  const asker = () => {
    let run: (() => void) | null = null;
    return { asked: async (r: () => void) => { run = r; return () => { run = null; }; }, ask: () => run?.() };
  };

  it("WRITES THE OPEN EDITORS, THEN SAYS SO ONCE", async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const a = asker();
    holdForRestart(async () => void order.push("saved"));
    const stop = startLeaveSave({ asked: a.asked, saved: async () => void order.push("leave_saved") });
    await vi.advanceTimersByTimeAsync(0);
    a.ask();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["saved", "leave_saved"]);
    stop();
  });

  it("a save that never settles is answered at RESTART_FLUSH_MS, no later", async () => {
    vi.useFakeTimers();
    const said: number[] = [];
    const a = asker();
    holdForRestart(() => new Promise<void>(() => {}));
    const stop = startLeaveSave({ asked: a.asked, saved: async () => void said.push(1) });
    await vi.advanceTimersByTimeAsync(0);
    a.ask();
    a.ask();
    await vi.advanceTimersByTimeAsync(RESTART_FLUSH_MS - 1);
    expect(said).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(said, "the quit waited out the shell's bound, or was answered twice").toEqual([1]);
    stop();
  });

  it("a letter that still offers Undo is sent before the window answers", async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    const a = asker();
    setSendsGoFirst(async () => {
      order.push("asked to send");
      await new Promise((done) => setTimeout(done, 900));
      order.push("sent");
      return true;
    });
    try {
      const stop = startLeaveSave({ asked: a.asked, saved: async () => void order.push("leave_saved") });
      await vi.advanceTimersByTimeAsync(0);
      a.ask();
      await vi.advanceTimersByTimeAsync(899);
      expect(order, "the window went while the letter was on its way").toEqual(["asked to send"]);
      await vi.advanceTimersByTimeAsync(1);
      expect(order).toEqual(["asked to send", "sent", "leave_saved"]);
      stop();
    } finally {
      setSendsGoFirst(null);
    }
  });

  it("a server that does not answer the letter, or refuses it, does not hold the quit past RESTART_FLUSH_MS", async () => {
    vi.useFakeTimers();
    const said: string[] = [];
    try {
      for (const [name, run] of [
        ["silent", () => new Promise<boolean>(() => {})],
        ["refused", () => Promise.reject(new Error("no line"))],
      ] as const) {
        const a = asker();
        setSendsGoFirst(run);
        const stop = startLeaveSave({ asked: a.asked, saved: async () => void said.push(name) });
        await vi.advanceTimersByTimeAsync(0);
        a.ask();
        await vi.advanceTimersByTimeAsync(RESTART_FLUSH_MS);
        stop();
      }
      expect(said).toEqual(["silent", "refused"]);
    } finally {
      setSendsGoFirst(null);
    }
  });

  it("listens on the shell's event and answers leave_saved after the save", async () => {
    vi.useFakeTimers();
    const calls: Array<{ command: string; event?: unknown }> = [];
    const callbacks: Array<(payload: unknown) => void> = [];
    const host = globalThis as { __TAURI_INTERNALS__?: unknown };
    host.__TAURI_INTERNALS__ = {
      invoke: async (command: string, payload?: { event?: unknown }) => {
        calls.push({ command, event: payload?.event });
      },
      transformCallback: (callback: (payload: unknown) => void) => callbacks.push(callback) - 1,
    };
    try {
      const order: string[] = [];
      holdForRestart(async () => void order.push(`saved after ${calls.length} calls`));
      const stop = startLeaveSave();
      await vi.advanceTimersByTimeAsync(0);
      expect(calls).toEqual([{ command: "plugin:event|listen", event: "shell://leave-asked" }]);
      callbacks[0]!(null);
      await vi.advanceTimersByTimeAsync(0);
      expect(order).toEqual(["saved after 1 calls"]);
      expect(calls.map((c) => c.command)).toEqual(["plugin:event|listen", "leave_saved"]);
      stop();
    } finally {
      delete host.__TAURI_INTERNALS__;
    }
  });
});
