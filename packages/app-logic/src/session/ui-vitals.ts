"use client";

/**
 * WHAT THE WINDOW FEELS LIKE, MEASURED BY THE WINDOW. `engine_vitals` and `renderer_vitals` say
 * what the two processes cost; neither says whether opening a message took 90 ms or 900. The shell
 * times itself: three startup marks, three interactions, two frame counters and the client engine's
 * derivation cost — a ring of the last hundred readings each, p50 and p95 every five minutes, on
 * the same clock as the other two lines. Every value is a count or a duration, so there is nowhere
 * to put an id, an address, a subject, a folder name or a query. There is no flag: an instrument
 * that has to be turned on is off during the incident.
 */
import { useEffect, useLayoutEffect } from "react";
import { reportTimeout } from "./report-events.js";
import { takeClientEngineVitals } from "@ohmail/client-engine";

/**
 * `useLayoutEffect` in a browser, `useEffect` on the server — `attachments.ts`'s module-scope
 * choice, for its two reasons: hooks must be the same hook on every render, and a bare
 * `useLayoutEffect` in a server render is a `console.error`. The layout phase is the point
 * here: it is the commit that put the new view's rows in the document.
 */
const useCommitEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/** The three interactions worth a percentile — the ones a person waits through. */
export type UiInteraction = "open" | "switch" | "search";

/** The two whose mark can outlive the interaction it was taken for — see {@link INTERACTION_TIMEOUT_MS}. */
type BoundedInteraction = "open" | "switch";

/**
 * THE LONGEST WAIT AN OPEN OR A SWITCH IS RECORDED AS. Past it the mark is a TIMEOUT, counted by
 * name (`openTimeouts`, `switchTimeouts`) and never a duration, so a mark nothing ended cannot
 * come back hours later as one reading (0.24.0, Windows: open p95 6 816 173 ms). `vitals.rs`
 * holds the same number and refuses a percentile above it from a window older than this rule.
 */
export const INTERACTION_TIMEOUT_MS = 30_000;

/** Times from the document origin. The first live rows still decide listUsable. */
export type UiStartupMark =
  | "shellPainted"
  | "listUsable"
  | "engineReady"
  | "hostReady"
  | "listCommitted"
  | "handoffDone"
  | "savedListPainted"
  | "firstAction"
  | "bodiesHydrated"
  | "settled";

/**
 * The last hundred readings per interaction.
 *
 * A ring and not a growing array: a window left open for a day would otherwise hold every reading
 * it ever took, which is a leak inside the instrument that exists to find leaks. A hundred is
 * enough for a p95 to mean something and small enough that the sort it costs is invisible.
 */
export const RING = 100;

/** Beside `engine_vitals` and `renderer_vitals`, which are also five minutes. */
export const REPORT_EVERY_MS = 5 * 60_000;

/**
 * THE RANGE A HOST MAY MOVE THE REPORT INTO. Five minutes is the right cadence for a window
 * somebody is using and the wrong one for a measurement run, which ends before the first report
 * and reads none of these figures. So the desktop shell — the only door with an environment to
 * read — may answer with a cadence, and these are the bounds it is answered within: the same two
 * numbers as `vitals.rs`, asserted equal by `ui-vitals-census.test.ts`.
 */
export const REPORT_MIN_MS = 1_000;
export const REPORT_MAX_MS = 60 * 60_000;

/** A frame that took longer than this is one somebody saw drop. 50 ms is three frames at 60 Hz. */
export const LONG_FRAME_MS = 50;

/** A task longer than this blocks every input for its whole duration. */
export const LONG_TASK_MS = 200;

/**
 * How long the frame sampler keeps running after the last thing somebody did.
 *
 * A frame-gap sampler that re-arms for ever is 60 callbacks a second for the life of the window,
 * which is a floor the instrument itself puts under the app it is measuring. Frame gaps are a fact
 * about INTERACTION — nobody drops a frame nobody was waiting for — so the sampler runs while the
 * window is being used and for ten seconds after, and not at all while the document is hidden.
 */
export const INTERACTION_QUIET_MS = 10_000;

/** The report, as the shell composes it: numbers and nulls, nothing else. */
export type UiVitalsReport = Record<string, number | null>;

/** Where a finished report goes. */
export type UiVitalsSink = (report: UiVitalsReport) => void;

interface Ring {
  values: number[];
  next: number;
  /** How many landed since the last report — `values` rolls, this does not. */
  sinceReport: number;
}

function newRing(): Ring {
  return { values: [], next: 0, sinceReport: 0 };
}

const rings: Record<UiInteraction, Ring> = {
  open: newRing(),
  switch: newRing(),
  search: newRing(),
};

const startup: Record<UiStartupMark, number | null> = {
  hostReady: null,
  listCommitted: null,
  handoffDone: null,
  savedListPainted: null,
  firstAction: null,
  bodiesHydrated: null,
  settled: null,
  shellPainted: null,
  listUsable: null,
  engineReady: null,
};

let longFrames = 0;
let longTasks = 0;
let sink: UiVitalsSink | null = null;
/** Opens and switches that passed {@link INTERACTION_TIMEOUT_MS} in this report window. */
const timeouts: Record<BoundedInteraction, number> = { open: 0, switch: 0 };

/**
 * THE STARTUP REPORT, EMITTED ONCE THE THREE MARKS ARE COMPLETE.
 *
 * Five minutes is the wrong clock for a start: a cell that launches the app, waits for the list and
 * closes it never reaches the interval, so it reads no mark at all — which is why every 0.19.0 start
 * figure on all three platforms is driver-timed and no platform has ever read `listUsableMs` for a
 * start. The VOCABULARY is the ordinary report's, so this is one more report, earlier, and not a
 * second shape the desktop's shell, its log line and the CI check would each have to learn.
 */
let startupEmitted = false;
let emitReport: (() => void) | null = null;

function flushStartupOnce(): void {
  if (startupEmitted || emitReport === null) return;
  if (startup.shellPainted === null || startup.listUsable === null || startup.engineReady === null) {
    return;
  }
  startupEmitted = true;
  emitReport();
}

/** A clock, or `null` where the runtime has none — nothing here invents a number. */
function nowMs(): number | null {
  return typeof performance === "object" && typeof performance.now === "function" ? performance.now() : null;
}

/**
 * Where the finished report goes. The desktop sets one at start-up that hands it to the shell
 * process, which writes it into `engine.log`; the web app sets none and the report goes to
 * `console.debug`, where somebody debugging their own tab can read it and nobody else ever sees
 * it. Set to `null` to go back to the console.
 */
export function setUiVitalsSink(next: UiVitalsSink | null): void {
  sink = next;
}

/**
 * A startup mark, measured from the document's own time origin — so `listUsableMs` IS "cold start
 * to a usable list" rather than a figure relative to something else that moved.
 *
 * ONCE PER MARK. A shell that re-mounts (a route change that unmounts the tree, a React strict
 * double-render in development) must not overwrite the real cold-start figure with a warm one.
 */
export function markStartup(mark: UiStartupMark): void {
  if (startup[mark] !== null) return;
  const at = nowMs();
  if (at === null) return;
  startup[mark] = at;
  if (typeof performance !== "undefined") performance.mark?.(`ohmail.${mark}`);
  if (mark === "listUsable") {
    for (const ready of listListeners) ready();
    listListeners.clear();
    if (timingArmed || (globalThis as { ohmailStartupBench?: boolean }).ohmailStartupBench === true)
      observeQuiet();
  }
  flushStartupOnce();
}

const listListeners = new Set<() => void>();

/** Only disk work may proceed on the fallback deadline. Network work still needs a live list. */
export function waitForList(): Promise<void> {
  return startup.listUsable === null
    ? new Promise((resolve) => listListeners.add(resolve))
    : Promise.resolve();
}

/** A visible list gets the first frame, even where idle callbacks are unavailable. */
export function idleAfterList(): Promise<void> {
  return new Promise<void>((resolve) => {
    const elapsed = (nowMs() ?? 0) - (startup.hostReady ?? nowMs() ?? 0);
    const finish = () => {
      clearTimeout(deadline);
      listListeners.delete(idle);
      resolve();
    };
    const idle = () =>
      afterPaint(() => {
        if (typeof requestIdleCallback === "function") requestIdleCallback(finish, { timeout: 2000 });
        else setTimeout(finish, 0);
      });
    const deadline = setTimeout(finish, Math.max(0, 5000 - elapsed));
    if (startup.listUsable === null) listListeners.add(idle);
    else idle();
  });
}

let timingArmed = false;
export function armStartupTiming(): void {
  timingArmed = true;
}

let stopQuiet: (() => void) | undefined;
function observeQuiet(): void {
  if (
    typeof PerformanceObserver === "undefined" ||
    !PerformanceObserver.supportedEntryTypes?.includes("resource")
  )
    return;
  let timer: ReturnType<typeof setTimeout>;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stopQuiet?.();
      markStartup("settled");
    }, 2000);
  };
  const observer = new PerformanceObserver(arm);
  observer.observe({ type: "resource" });
  const deadline = setTimeout(() => stopQuiet?.(), 30000);
  stopQuiet = () => {
    clearTimeout(deadline);
    observer.disconnect();
    clearTimeout(timer);
    stopQuiet = undefined;
  };
  arm();
}

/** What the startup marks currently hold — for a test, and for the report. */
export function startupMarks(): Record<UiStartupMark, number | null> {
  return { ...startup };
}

/**
 * Record one finished interaction, in milliseconds.
 *
 * A negative or non-finite reading is dropped rather than stored: a clock that went backwards is
 * not a fast interaction, and one bad point moves a p95 more than a hundred good ones. An open or
 * a switch past the bound is a timeout, never a duration — this is the one door into the rings.
 */
export function recordInteraction(kind: UiInteraction, ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) return;
  if (kind !== "search" && ms > INTERACTION_TIMEOUT_MS) {
    reportTimeout(kind);
    timeouts[kind] += 1;
    return;
  }
  const ring = rings[kind];
  if (ring.values.length < RING) ring.values.push(ms);
  else ring.values[ring.next] = ms;
  ring.next = (ring.next + 1) % RING;
  ring.sinceReport += 1;
}

/* ── the pending interactions, each one start → the paint that ends it ───────────────────────── */

/**
 * THE ONE OPEN IN FLIGHT, and which message ends it. Another open or a view switch supersedes it
 * and it records nothing for itself; past the bound it is one timeout ({@link expirePending}).
 */
let pendingOpen: { id: string; at: number } | null = null;
/** Messages whose body a pane has on screen: how many panes, and when the first one showed it. */
const bodiesShown = new Map<string, { panes: number; since: number | null }>();
/**
 * THE LAST PRESS OR KEY, which an open is timed FROM. The pane ends a mirrored body's open in the
 * commit that shows it, before the bar can begin the mark, so the press is the only start that
 * comes first. Taken by the first open after it, and only within {@link OPEN_INPUT_WINDOW_MS}.
 */
let lastInput: number | null = null;
let pressedLetter: string | null = null;
let committedShell: { id: string; at: number } | null = null;
/** An open marked this long after the last press is not that press's open. */
export const OPEN_INPUT_WINDOW_MS = 5_000;
/** The route key of the view on screen, or `null` while the shell shows a placeholder. */
let viewShown: string | null = null;
/**
 * The switch in flight: when it was asked for, and WHICH view has to be on screen to end it.
 *
 * The key is the route key of the view the press asked for ({@link beginSwitch}), so the commit
 * of the view somebody is LEAVING can never end the mark, and a second press before the first
 * view arrived owns the reading rather than being dropped in silence.
 */
let pendingSwitch: { key: string; at: number } | null = null;
let pendingSearch: number | null = null;

/**
 * A mark past {@link INTERACTION_TIMEOUT_MS} becomes ONE timeout and is gone, so nothing can end
 * it later. Asked at every begin, end and report rather than on a timer: an idle window pays
 * nothing, and the report that follows the expiry is the one that counts it.
 */
function expirePending(now: number): void {
  if (pendingOpen !== null && now - pendingOpen.at > INTERACTION_TIMEOUT_MS) {
    pendingOpen = null;
    reportTimeout("open");
    timeouts.open += 1;
  }
  if (pendingSwitch !== null && now - pendingSwitch.at > INTERACTION_TIMEOUT_MS) {
    pendingSwitch = null;
    reportTimeout("switch");
    timeouts.switch += 1;
  }
}

/**
 * A message was asked for; the mark ends when THAT message's body is on screen ({@link endOpen}).
 *
 * Timed from the press that asked for it ({@link lastInput}). The pane ends in a LAYOUT effect and
 * this runs from the bar's PASSIVE one, so a body in the mirror is already on screen here: shown
 * since the press, the open is recorded at the next paint; shown before it, or with no press to
 * start from, it waited for nothing and records nothing. Either way it supersedes the one before.
 */
export function beginOpen(messageId: string): void {
  const at = nowMs();
  if (at === null) return;
  expirePending(at);
  const press = lastInput !== null && at - lastInput <= OPEN_INPUT_WINDOW_MS ? lastInput : null;
  lastInput = null;
  pressedLetter = press === null ? null : messageId;
  if (press !== null && committedShell?.id === messageId && committedShell.at >= press)
    markStartup("firstAction");
  const shown = bodiesShown.get(messageId);
  if (shown === undefined) {
    pendingOpen = { id: messageId, at: press ?? at };
    return;
  }
  pendingOpen = null;
  if (press === null || shown.since === null || shown.since < press) return;
  afterPaint(() => {
    const ended = nowMs();
    if (ended !== null) recordInteraction("open", ended - press);
  });
}

/** A press or a key: the start the next open is timed from. */
export function noteInput(): void {
  lastInput = nowMs();
}

/** The reading was closed: an open still waiting is abandoned, and records nothing — not a timeout. */
export function abandonOpen(): void {
  pendingOpen = null;
  pressedLetter = null;
  committedShell = null;
}

export function markLetterShell(messageId: string): void {
  const at = nowMs();
  if (at === null) return;
  committedShell = { id: messageId, at };
  if (pressedLetter === messageId) markStartup("firstAction");
}

/**
 * That message's body is committed — record the open after the paint that shows it, and hold the
 * message as ON SCREEN until the returned function runs (the pane's effect cleanup). Silent when
 * this message's open is not the one pending: a body can arrive unasked.
 *
 * The caller is a LAYOUT effect on a terminal body state (the shared Reader), so this runs in the
 * commit that put the text in the document; the paint is the other frame a reader waits through.
 */
export function endOpen(messageId: string): () => void {
  const at = nowMs();
  const was = bodiesShown.get(messageId);
  bodiesShown.set(messageId, was ? { ...was, panes: was.panes + 1 } : { panes: 1, since: at });
  let held = true;
  const gone = (): void => {
    if (!held) return;
    held = false;
    const now = bodiesShown.get(messageId);
    if (now && now.panes > 1) bodiesShown.set(messageId, { ...now, panes: now.panes - 1 });
    else bodiesShown.delete(messageId);
  };
  if (at !== null) expirePending(at);
  const pending = pendingOpen;
  if (pending === null || pending.id !== messageId) return gone;
  pendingOpen = null;
  afterPaint(() => {
    const ended = nowMs();
    if (ended !== null) recordInteraction("open", ended - pending.at);
  });
  return gone;
}

/**
 * A view or folder switch was asked for, naming the view the press asks FOR (its route key).
 *
 * The end is {@link endSwitch}, from the commit that puts the target view on screen. A second
 * press before the first view committed OWNS the reading; a press to the view ALREADY on screen
 * re-commits nothing, so it marks nothing; and any switch supersedes the open in flight, whose
 * reading is being left.
 */
export function beginSwitch(viewKey: string): void {
  const at = nowMs();
  if (at === null) return;
  expirePending(at);
  pendingOpen = null;
  pendingSwitch = viewKey === viewShown ? null : { key: viewKey, at };
}

/**
 * That view is committed — record the switch after the paint that shows it.
 *
 * Silent unless the pending mark named THIS view: the outgoing view's last commit, a re-render of
 * a view nobody navigated to, and the first view of a session all pass through here with nothing
 * pending or with another key, and none of them is a switch somebody waited through.
 */
export function endSwitch(viewKey: string): void {
  viewShown = viewKey;
  const at = nowMs();
  if (at !== null) expirePending(at);
  const pending = pendingSwitch;
  if (pending === null || pending.key !== viewKey) return;
  pendingSwitch = null;
  afterPaint(() => {
    const ended = nowMs();
    if (ended !== null) recordInteraction("switch", ended - pending.at);
  });
}

/**
 * THE SWITCH ENDS WHERE THE NEW VIEW DOES: pass the target view's route key once its first row —
 * or the empty state that IS its answer — is being committed, and `null` while what is on screen
 * is still a placeholder. A layout effect, so the mark is taken in the commit that put the rows in
 * the document rather than a render later; {@link endSwitch} then waits for the paint.
 */
export function useSwitchEnd(viewKey: string | null): void {
  useCommitEffect(() => {
    if (viewKey !== null) endSwitch(viewKey);
    else viewShown = null;
  }, [viewKey]);
}

/**
 * WHICH PLACE A SWITCH ASKS FOR, in the new shell: its place and its part, never the letter open in it (reading a
 * letter inside a list is the open mark). The one spelling both ends use: the frame's `go` starts the mark with it,
 * and a place's seat ends it with it ({@link useSwitchEnded}).
 */
export function placeSwitchKey(at: { readonly place: string; readonly sub: string | null }): string {
  return at.sub === null ? at.place : `${at.place}/${at.sub}`;
}

/**
 * A PLACE'S SEAT ENDS THE SWITCH MARK, once, where it stands: `onScreen` once its own rows, or the empty state that is
 * its answer, are committed, and `false` while what it shows is still a placeholder. Every seat calls it once with the
 * address it stands at; the frame's `go` started the mark (the contract's recipe for a seat).
 */
export function useSwitchEnded(
  at: { readonly place: string; readonly sub: string | null },
  onScreen: boolean,
): void {
  const key = placeSwitchKey(at);
  useSwitchEnd(onScreen ? key : null);
  /* A seat that leaves takes its place off the screen: a way back to it is a switch again, whether or not the place
     between called this hook yet. */
  useCommitEffect(
    () => () => {
      if (viewShown === key) viewShown = null;
    },
    [key],
  );
}

/** A search was submitted; {@link endSearch} runs when its first results are on screen. */
export function beginSearch(): void {
  const at = nowMs();
  if (at === null) return;
  pendingSearch = at;
}

/** The first results for the pending search are rendered. */
export function endSearch(): void {
  const started = pendingSearch;
  if (started === null) return;
  pendingSearch = null;
  const at = nowMs();
  if (at !== null) recordInteraction("search", at - started);
}

/** Run after the next paint, or immediately where there is no frame loop (SSR, a test). */
function afterPaint(run: () => void): void {
  if (typeof requestAnimationFrame !== "function") {
    run();
    return;
  }
  requestAnimationFrame(() => requestAnimationFrame(run));
}

/* ── percentiles ─────────────────────────────────────────────────────────────────────────────── */

/**
 * The p-th percentile of a ring, rounded to a millisecond, or `null` when nothing is in it.
 *
 * Nearest-rank, which is the definition that needs no interpolation and cannot answer a value
 * nobody measured: p95 of a hundred readings is the 95th slowest one, and p95 of three readings is
 * the slowest of the three — honestly imprecise rather than falsely smooth.
 */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return Math.round(sorted[index]!);
}

/* ── the frame sampler ───────────────────────────────────────────────────────────────────────── */

let frameHandle: number | null = null;
/**
 * NULL AND NOT ZERO. A frame timestamp of zero is a real reading — the first frame of a document
 * that has just started — and a zero sentinel made the frame after it look like a first frame too,
 * so the sampler counted nothing at all for the first two frames of every session. Found by its
 * own test, which is why the sentinel is a different type from the value.
 */
let lastFrameAt: number | null = null;
/**
 * How many frames the sampler actually saw in this report window.
 *
 * `longFrames: 0` out of a window that sampled NOTHING is a perfect score for a measurement that
 * never happened, and that is the one reading an instrument may not give. Zero frames seen makes
 * the field `null` — "not measured" — which is what an untouched five minutes honestly is.
 */
let framesSeen = 0;
/** The sampler runs until this moment; every interaction pushes it out. */
let activeUntil = 0;
let taskObserver: PerformanceObserver | null = null;
/** Undoes the arming listeners, or `null` when none are attached. */
let detachArming: (() => void) | null = null;

/**
 * ONE frame observed — the whole rule, and the function the sampler runs.
 *
 * Exported so its test drives THIS and not a copy of it: a test that re-implemented "longer than
 * 50 ms counts" would go on passing after somebody changed the rule here.
 */
export function sampleFrame(at: number): void {
  if (lastFrameAt !== null && at - lastFrameAt > LONG_FRAME_MS) longFrames += 1;
  lastFrameAt = at;
  framesSeen += 1;
}

/** Is this document hidden? `false` where there is no document to ask. */
function hiddenNow(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/**
 * The loop. Allocates nothing per frame, and stops itself: the quiet window having run out, or
 * the document having gone hidden, ends it until somebody does something again.
 */
function onFrame(at: number): void {
  if (hiddenNow() || Date.now() > activeUntil) {
    frameHandle = null;
    // The gap ACROSS a stop is not a dropped frame — see {@link lastFrameAt}.
    lastFrameAt = null;
    return;
  }
  sampleFrame(at);
  frameHandle = requestAnimationFrame(onFrame);
}

/**
 * Somebody is using the window: run the sampler, and keep running for
 * {@link INTERACTION_QUIET_MS} after the last of it. Never while hidden — a background tab's frame
 * gaps are the browser's throttling, not the app's cost, and measuring them would make every
 * report about whichever tab the reader left open.
 */
export function armUiVitalsSampler(): void {
  if (hiddenNow()) return;
  activeUntil = Date.now() + INTERACTION_QUIET_MS;
  if (typeof requestAnimationFrame === "function" && frameHandle === null) {
    // The gap to the PREVIOUS window's last frame is not a dropped frame.
    lastFrameAt = null;
    frameHandle = requestAnimationFrame(onFrame);
  }
}

function startSampler(): void {
  /* The four things a person does with a window, plus the return to a tab they had left. `scroll`
     and `wheel` are captured because neither reaches the document from inside a scroller on its
     own; all five are passive — this arms an instrument, it never answers the gesture. */
  if (typeof document !== "undefined" && detachArming === null) {
    const arm = (): void => armUiVitalsSampler();
    const press = (): void => {
      noteInput();
      armUiVitalsSampler();
    };
    const opts = { capture: true, passive: true } as const;
    const events = ["wheel", "scroll", "visibilitychange"] as const;
    const presses = ["pointerdown", "keydown"] as const;
    for (const e of events) document.addEventListener(e, arm, opts);
    for (const e of presses) document.addEventListener(e, press, opts);
    detachArming = () => {
      for (const e of events) document.removeEventListener(e, arm, opts);
      for (const e of presses) document.removeEventListener(e, press, opts);
    };
  }
  // The load IS the first interaction: a cold start is exactly the window whose frames matter.
  armUiVitalsSampler();
  /* `longtask` is Chromium's and is absent on WebKit, which is the Linux and macOS desktops. The
     frame counter above is present everywhere and is the reading that survives; a browser without
     the observer reports `longTasks: 0`, which is why the two are separate fields. */
  if (typeof PerformanceObserver === "function" && taskObserver === null) {
    try {
      const observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration > LONG_TASK_MS) longTasks += 1;
        }
      });
      observer.observe({ type: "longtask", buffered: false });
      taskObserver = observer;
    } catch {
      // An engine that has the constructor and not the entry type throws here. Not a failure:
      // the frame counter is the measurement, and this is the extra one.
      taskObserver = null;
    }
  }
}

function stopSampler(): void {
  if (frameHandle !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(frameHandle);
  }
  frameHandle = null;
  activeUntil = 0;
  detachArming?.();
  detachArming = null;
  taskObserver?.disconnect();
  taskObserver = null;
}

/* ── the report ──────────────────────────────────────────────────────────────────────────────── */

/**
 * Compose one report and start the next window.
 *
 * The percentiles come off the ROLLING ring (the last hundred, however long they took to
 * accumulate) and the counts off the window (how many happened in these five minutes) — the first
 * answers "how fast is it", the second "how much did somebody do", and folding them into one
 * number would lose both.
 */
export function takeUiVitals(): UiVitalsReport {
  const engine = takeClientEngineVitals();
  const at = nowMs();
  if (at !== null) expirePending(at);
  const report: UiVitalsReport = {
    shellPaintedMs: rounded(startup.shellPainted),
    listUsableMs: rounded(startup.listUsable),
    engineReadyMs: rounded(startup.engineReady),
    openP50Ms: percentile(rings.open.values, 50),
    openP95Ms: percentile(rings.open.values, 95),
    openCount: rings.open.sinceReport,
    openTimeouts: timeouts.open,
    switchP50Ms: percentile(rings.switch.values, 50),
    switchP95Ms: percentile(rings.switch.values, 95),
    switchCount: rings.switch.sinceReport,
    switchTimeouts: timeouts.switch,
    searchP50Ms: percentile(rings.search.values, 50),
    searchP95Ms: percentile(rings.search.values, 95),
    searchCount: rings.search.sinceReport,
    // `null` and not `0` when the sampler saw no frame at all in this window — see {@link framesSeen}.
    longFrames: framesSeen === 0 ? null : longFrames,
    longTasks,
    // The WORST derivation in the window, not the mean: a mean over two thousand of them hides the
    // one that held the thread for a quarter of a second.
    deriveMs: engine.derives === 0 ? null : engine.deriveMsMax,
    /* AND WHAT THE WINDOW IS USUALLY LIKE, beside what its worst moment was. The max alone cannot
       say whether a mailbox is slow or had one bad pass, which is the question a reader asks of a
       large mailbox; the count says how many bumps paid it. `deriveCount` is a plain count — zero
       derivations in five minutes is a real reading — while the three durations are `null` rather
       than `0`, because a window that derived nothing measured no milliseconds. */
    deriveP50Ms: engine.deriveMsP50,
    deriveP95Ms: engine.deriveMsP95,
    deriveCount: engine.derives,
    notifiesPer5min: engine.notifies,
    // A GAUGE beside the counters: how many messages the mirror holds now. History and Search read
    // pages of the store and never write them here, so this stays under the window's bound.
    mirrorMessages: engine.mirrorMessages,
    uptimeMin: at === null ? null : Math.floor(at / 60_000),
  };
  rings.open.sinceReport = 0;
  rings.switch.sinceReport = 0;
  rings.search.sinceReport = 0;
  timeouts.open = 0;
  timeouts.switch = 0;
  longFrames = 0;
  longTasks = 0;
  framesSeen = 0;
  return report;
}

function rounded(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}

/** The cadence a host asked for, or `null` for the one this module ships with. */
let intervalOverrideMs: number | null = null;
/** Re-arms a running report on a new cadence, or `null` when none is running. */
let retime: (() => void) | null = null;

/**
 * THE CADENCE THE HOST ASKED FOR, taken from the answer to a report rather than from a setting.
 *
 * A window cannot read the process environment, so the knob lives in the desktop shell and rides
 * back on the `ui_vitals` call this instrument already makes. `null`, a non-number and anything
 * outside {@link REPORT_MIN_MS}..{@link REPORT_MAX_MS} are all "no answer" and leave the shipped
 * cadence standing — a shell one version ahead cannot talk this window into reporting every
 * millisecond, which would make the instrument a cost on the thing it measures.
 */
export function setUiVitalsInterval(ms: number | null): void {
  if (ms === null || !Number.isFinite(ms) || ms < REPORT_MIN_MS || ms > REPORT_MAX_MS) return;
  const next = Math.round(ms);
  if (next === intervalOverrideMs) return;
  intervalOverrideMs = next;
  retime?.();
}

/**
 * Start the instrument: the frame sampler, the long-task observer, and the five-minute report.
 * Answers the stop function.
 *
 * Idempotent by the caller rather than here — {@link useUiVitals} mounts once, and a second
 * shell in one document is not a state this app has.
 */
export function startUiVitals(intervalMs: number = REPORT_EVERY_MS): () => void {
  startSampler();
  const emit = (): void => {
    const report = takeUiVitals();
    if (sink) sink(report);
    else if (typeof console === "object" && typeof console.debug === "function") {
      console.debug("ui_vitals", report);
    }
  };
  let timer = setInterval(emit, intervalOverrideMs ?? intervalMs);
  retime = () => {
    clearInterval(timer);
    timer = setInterval(emit, intervalOverrideMs ?? intervalMs);
  };
  // Armed AFTER `emit` exists and flushed immediately: `shellPainted` is marked by the same effect
  // that calls this, one line earlier, so a start whose other two marks are already in is reported
  // here rather than waiting out an interval it may never see.
  emitReport = emit;
  flushStartupOnce();
  return () => {
    clearInterval(timer);
    retime = null;
    emitReport = null;
    stopSampler();
  };
}

/** The shell's one mount of the instrument. Always on: there is no flag and no setting. */
export function useUiVitals(): void {
  useEffect(() => {
    // The shell is on screen the moment this effect runs — the mark is taken here rather than at
    // module load, which is before React has rendered anything.
    markStartup("shellPainted");
    return startUiVitals();
  }, []);
}

/** Everything back to nothing. A TEST seam: the counters are module state and suites share it. */
export function resetUiVitalsForTest(): void {
  // The sampler and its arming listeners are module state too: a suite that left one running
  // would arm the next suite's window from the previous one's events.
  stopSampler();
  startupEmitted = false;
  emitReport = null;
  intervalOverrideMs = null;
  retime = null;
  rings.open = newRing();
  rings.switch = newRing();
  rings.search = newRing();
  listListeners.clear();
  timingArmed = false;
  stopQuiet?.();
  startup.hostReady =
    startup.listCommitted =
    startup.handoffDone =
    startup.savedListPainted =
    startup.firstAction =
    startup.bodiesHydrated =
    startup.settled =
      null;
  startup.shellPainted = null;
  startup.listUsable = null;
  startup.engineReady = null;
  longFrames = 0;
  longTasks = 0;
  framesSeen = 0;
  activeUntil = 0;
  pendingOpen = null;
  bodiesShown.clear();
  pressedLetter = null;
  committedShell = null;
  lastInput = null;
  viewShown = null;
  timeouts.open = 0;
  timeouts.switch = 0;
  pendingSwitch = null;
  pendingSearch = null;
  lastFrameAt = null;
  sink = null;
  takeClientEngineVitals();
}
