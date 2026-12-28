import { phoneChangeWait } from "@ohmail/app-logic/session/change-wait";
import type { WakeStreamLike } from "@ohmail/app-logic/session/sync-scheduler";

/**
 * THE OPEN PHONE KEEPS DRAINING — the cadence the web and the desktop already had. The engine has
 * no loop of its own (`start()`/`syncOnce()` are one round each), so before this a live session
 * drained once at adoption and then only on a press or a push wake: an open phone read "As of …"
 * for as long as nobody pulled. Pure — no React Native, no network — so the suite drives it with a
 * fake lifecycle and a hand-turned clock; `connection.tsx` hands in `AppState` and the rounds.
 */

/**
 * The foreground cadence: the web's `POLL_MS`, the visible-tab rule when no wake stream carries the
 * tab. The phone is exactly that window — the same engine with a foreground wait — and a push wake, where
 * one exists, only pulls a round earlier (`syncNow` joins the one in flight).
 */
export const FOREGROUND_DRAIN_MS = 8_000;

/** The web's `BACKOFF_CAP_MS`: a failing round waits longer each time, never past a minute. */
export const DRAIN_BACKOFF_CAP_MS = 60_000;

/** An idle phone's slowest round: a round that found nothing new doubles the wait up to here. */
export const IDLE_DRAIN_CAP_MS = 60_000;

/** The app's lifecycle as the cadence reads it — React Native's `AppState` in the app. */
export interface AppLifecycle {
  now(): string | null | undefined;
  subscribe(listener: (status: string) => void): () => void;
}

/** The network door, as the cadence reads it (`network-door.ts#NetworkWatch`). */
export interface CadenceNetwork {
  now(): string;
  subscribe(listener: (state: string) => void): () => void;
}

/** The clock the next round is armed on — `setTimeout` in the app, a hand-turned one in the suite. */
export interface CadenceTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** A touch, a push wake, a pull: anything that says someone is looking (`net/activity.ts`). */
export interface CadenceActivity {
  subscribe(listener: () => void): () => void;
}

export interface KeepDraining {
  listen?: Parameters<typeof phoneChangeWait>[0];
  /** One round, joined onto any in flight; resolves the consecutive failures after it (0 = ok). */
  round(): Promise<number>;
  lifecycle: AppLifecycle;
  timers?: CadenceTimers;
  everyMs?: number;
  capMs?: number;
  /** Absent, or `unknown`, the cadence runs as it always did. */
  network?: CadenceNetwork;
  /**
   * The mirror's change stamp (`store.version()`). A round after which it has not moved is idle,
   * and idle rounds space out to {@link IDLE_DRAIN_CAP_MS}. Absent, every round is at `everyMs`.
   */
  changes?: () => number;
  /** Resets the idle spacing at once: the next round is at most `everyMs` away. */
  activity?: CadenceActivity;
  idleCapMs?: number;
  /** Milliseconds now, on the same clock as `timers`. */
  clock?: () => number;
  /** Bring an idle round forward for a scheduled return. */
  idleDelay?: (spaced: number, every: number) => number;
}

/**
 * The idle spacing for one session: only a phone that asks a server. The standalone door's organizer
 * files mail on its own timer, which no touch reports, and waiting there spares no request.
 */
export function idleSpacing(
  session: { standalone: boolean; store: { version(): number } },
  activity: CadenceActivity,
  idleDelay?: KeepDraining["idleDelay"],
): Pick<KeepDraining, "changes" | "activity" | "idleDelay"> {
  return session.standalone ? {} : { changes: () => session.store.version(), activity, ...(idleDelay ? { idleDelay } : {}) };
}

const realTimers: CadenceTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** React Native reports `null` briefly while AppState is resolving at launch. The visible app
 * is the only place this cadence is created, so treating that gap as foreground prevents a
 * session whose state event never arrives from losing its polling loop. */
const foreground = (status: string | null | undefined): boolean => status === "active" || status == null;

/** How long after a settled round the next one runs: the cadence, doubling per failure to the cap. */
export function nextDrainDelay(failures: number, everyMs = FOREGROUND_DRAIN_MS, capMs = DRAIN_BACKOFF_CAP_MS): number {
  if (failures <= 0) return everyMs;
  return Math.min(everyMs * 2 ** (failures - 1), capMs);
}

/** How long after an ok round the next one runs: the cadence, doubling per idle round to the cap. */
export function nextIdleDelay(idle: number, everyMs = FOREGROUND_DRAIN_MS, capMs = IDLE_DRAIN_CAP_MS): number {
  return Math.min(everyMs * 2 ** Math.max(0, idle), Math.max(everyMs, capMs));
}

/**
 * Start the cadence for one session; answers its stop. Only `active` arms a timer — any other status
 * clears it, so a backgrounded app holds none — and a return to `active` drains at once rather than
 * waiting out an interval. The first timer counts from the start: the session's first drain is the
 * adoption's own, and a tick that lands while it runs joins it.
 */
export function keepDraining(opts: KeepDraining): () => void {
  const timers = opts.timers ?? realTimers;
  const every = opts.everyMs ?? FOREGROUND_DRAIN_MS;
  const cap = opts.capMs ?? DRAIN_BACKOFF_CAP_MS;
  const idleCap = opts.idleCapMs ?? IDLE_DRAIN_CAP_MS;
  /* The deadlines here are intervals against one elapsed clock, and `timers` counts elapsed time:
     the wall clock can jump (a system clock correction) without moving that. */
  const clock = opts.clock ?? (() => performance.now());
  let stopped = false;
  let handle: unknown = null;
  let dueAt = 0;
  let running = false;
  /* IDLE ROUNDS IN A ROW, the stamp the last ok round left, and whether someone was active while a
     round was in the air (that round then counts as the answer to them, not as idle). */
  let idle = 0;
  let seen: number | null = null;
  let woke = false;
  let failing = false;
  let stream: WakeStreamLike | undefined;
  let again = false;
  const open = opts.listen ? phoneChangeWait(opts.listen, true) : null;
  let retryAt = 0;
  /* ONE EARLY PULL PER BACKOFF: a return while a round runs is remembered for its settlement, and
     retryAfter is the earliest the next early pull may run — a wobbling network gets no free rounds. */
  let returning = false;
  let retryAfter = 0;
  function drainNow(): void {
    if (running) { again = true; return; }
    disarm();
    tick();
  }
  function listen(): void {
    if (!open || stopped || stream || clock() < retryAt || !foreground(opts.lifecycle.now())
      || opts.network?.now() === "offline") return;
    const wait = open();
    if (!wait) return;
    stream = wait;
    const drain = () => {
      if (stream !== wait) return;
      drainNow();
    };
    wait.addEventListener("open", drain);
    wait.addEventListener("sync", drain);
    wait.addEventListener("error", () => {
      if (stream !== wait) return;
      stream = undefined;
      retryAt = clock() + 60_000;
      if (!running && !failing) pullToCadence();
    });
  }
  const disconnect = () => {
    stream?.close();
    stream = undefined;
    again = false;
    returning = false;
  };

  const disarm = (): void => {
    if (handle !== null) timers.clear(handle);
    handle = null;
  };
  const arm = (ms: number): void => {
    disarm();
    if (stopped || !foreground(opts.lifecycle.now())) return;
    dueAt = clock() + ms;
    handle = timers.set(tick, ms);
  };
  /* Bring a check forward to the plain cadence, but keep a timer already armed for sooner. */
  const pullToCadence = (): void => {
    if (handle === null || dueAt - clock() > every) arm(every);
  };
  function tick(): void {
    handle = null;
    if (stopped || running || !foreground(opts.lifecycle.now())) return;
    // NO NETWORK ON THE PHONE: nothing to ask, and no failure to count — the return drains.
    if (opts.network?.now() === "offline") { arm(every); return; }
    listen();
    running = true;
    void opts.round()
      .catch(() => 1)
      .then((failures) => {
        running = false;
        const remembered = returning;
        returning = false;
        failing = failures > 0;
        if (failing) {
          const delay = nextDrainDelay(failures, every, cap);
          const back = remembered && foreground(opts.lifecycle.now()) && opts.network?.now() !== "offline"
            && clock() >= retryAfter;
          disconnect();
          // A remembered return pulls once now; the wait is then held until it would have ended.
          if (back) { retryAfter = clock() + delay; tick(); return; }
          arm(delay);
          return;
        }
        retryAfter = 0;
        if (again) { again = false; tick(); return; }
        if (opts.changes) {
          const stamp = opts.changes();
          idle = !woke && seen !== null && stamp === seen ? idle + 1 : 0;
          seen = stamp;
        }
        woke = false;
        const spaced = stream?.readyState === 1 ? 90_000 : nextIdleDelay(idle, every, idleCap);
        arm(opts.idleDelay?.(spaced, every) ?? spaced);
      });
  }

  const unsubscribe = opts.lifecycle.subscribe((status) => {
    if (status !== "active") { disconnect(); disarm(); return; }
    // Back in front: drain now; a round in the air takes this wake as one queued follow-up.
    idle = 0;
    woke = true;
    drainNow();
  });
  /* THE RETURN OF THE NETWORK DRAINS AT ONCE: it used to wait out a failure
     backoff of up to a minute, so "As of …" stood for 30-50 s after the phone was back. */
  const unwatch = opts.network?.subscribe((state) => {
    if (state === "offline") disconnect();
    if (state !== "online" || stopped || !foreground(opts.lifecycle.now())) return;
    // Suppressed inside the backoff hold — the armed timer stays untouched.
    if (clock() < retryAfter) return;
    idle = 0;
    woke = true;
    if (running) { returning = true; return; }
    // An early pull during a failing wait is spent: no further return counts until its due time.
    if (failing) retryAfter = dueAt;
    disarm();
    tick();
  });
  /* SOMEONE IS LOOKING: an idle spacing ends now, so a change shows within one round of the touch.
     At the plain cadence there is nothing to shorten, and a failure's backoff is the server's. */
  const unpoke = opts.activity?.subscribe(() => {
    if (stopped) return;
    if (running) { woke = true; return; }
    const spaced = idle > 0 && !failing && stream?.readyState !== 1;
    idle = 0;
    if (spaced && handle !== null) pullToCadence();
  });
  arm(every);
  listen();

  return () => {
    stopped = true;
    disconnect();
    disarm();
    unsubscribe();
    unwatch?.();
    unpoke?.();
  };
}
