import { WAKE_STREAM_REASK_MS, wakeDelay } from "./wake-delay.js";
import type { WakeStreamLike } from "./sync-scheduler.js";

export { wakeDelay };

type Real = () => WakeStreamLike;
interface Options {
  owner: string | null;
  family: string | null;
  visibility: (EventTarget & { readonly visibilityState: string }) | null;
  window: EventTarget;
  locks: () => LockManager;
  watchSharing?: (disable: () => void) => () => void;
  holds: () => boolean;
  signedOut: (stop: () => void) => () => void;
}

type Hint = { v: 1; t: "sync" | "ping" | "down"; owner: string; family: string; seq: string };
const silence = 25_000;
// Canonical sequences never have a leading zero. This pulse proves a live
// contender backing off, but never opens a follower or relaxes its poll.
const backingOff = "00";
// A rollback releases the lock for all tabs. As with a silence fallback,
// the only effect of this hint is to resume independent authenticated reads.
const independent = "000";

function valid(data: unknown, owner: string, family: string): data is Hint {
  if (!data || typeof data !== "object" || Object.keys(data).length !== 5) return false;
  const hint = data as Partial<Hint>;
  return (
    hint.v === 1 &&
    hint.owner === owner &&
    hint.family === family &&
    (hint.t === "sync" || hint.t === "ping" || hint.t === "down") &&
    typeof hint.seq === "string" &&
    /^\d+$/.test(hint.seq)
  );
}

type Browser = Options & { owner: string; family: string; visibility: NonNullable<Options["visibility"]> };

export function sharedWake(real: Real, options: Options): Real {
  const { owner, family, visibility } = options;
  if (!owner || !family || !visibility) return real;
  const page = { independent: false, shared: true };
  return () => {
    if (!page.shared) return real();
    try {
      const locks = options.locks();
      if (!locks?.request || typeof BroadcastChannel !== "function") return real();
      const channel = new BroadcastChannel("ohmail-wake:" + owner);
      return new SharedWake(real, { ...options, owner, family, visibility }, locks, channel, page);
    } catch {
      return real();
    }
  };
}

class SharedWake implements WakeStreamLike {
  private readonly listeners = new Map<string, Set<() => void>>();
  private state = 0;
  private source?: WakeStreamLike;
  private release?: () => void;
  private queued?: AbortController;
  private fallback?: ReturnType<typeof setTimeout>;
  private election?: ReturnType<typeof setTimeout>;
  private hidden?: ReturnType<typeof setTimeout>;
  private retryDue?: () => boolean;
  private suspended = false;
  private readonly stopWatching?: () => void;
  private pulse?: ReturnType<typeof setInterval>;
  private trailing?: ReturnType<typeof setTimeout>;
  private last = -Infinity;
  private seen?: string;
  private proven = false;
  private sequence = 0;
  private readonly stopSignOut: () => void;

  constructor(
    private readonly real: Real,
    private readonly tab: Browser,
    private readonly locks: LockManager,
    private readonly channel: BroadcastChannel,
    private readonly page: { independent: boolean; shared: boolean },
  ) {
    channel.onmessage = ({ data }) => this.receive(data);
    tab.visibility.addEventListener("visibilitychange", this.change);
    tab.visibility.addEventListener("freeze", this.suspend);
    tab.window.addEventListener("pagehide", this.suspend);
    tab.visibility.addEventListener("resume", this.resume);
    tab.window.addEventListener("pageshow", this.resume);
    this.stopWatching = tab.watchSharing?.(this.disable);
    this.stopSignOut = tab.signedOut(this.leave);
    // Let the scheduler attach its error listener before a stale session can refuse the wake.
    void Promise.resolve().then(() => {
      if (this.state === 2 || !this.visible()) return;
      if (page.independent) this.dial();
      else this.waitForProof();
      this.queue();
    });
  }

  get readyState() {
    return this.state;
  }
  get silenceMs() {
    return this.source ? this.source.silenceMs : silence;
  }
  get hiddenGraceMs() {
    return this.release ? 2000 : 0;
  }
  get missed() {
    return this.source?.missed;
  }

  settled() {
    if (this.retryDue?.()) this.dial();
  }

  silent() {
    if (this.source) this.source.silent?.();
    else this.page.independent = true;
  }

  addEventListener(type: string, listener: () => void) {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  private visible() {
    return !this.suspended && this.tab.visibility.visibilityState === "visible";
  }
  private emit(event: string) {
    for (const listener of this.listeners.get(event) ?? []) listener();
  }

  private post(t: Hint["t"]) {
    if (!this.release) return;
    const { owner, family } = this.tab;
    const seq = !this.page.shared
      ? independent
      : t === "ping" && this.retryDue !== undefined
        ? backingOff
        : String(this.sequence);
    try {
      this.channel.postMessage({ v: 1, t, owner, family, seq } satisfies Hint);
    } catch {
      /* Each follower has its own silence bound. */
    }
  }

  private drop() {
    this.retryDue = undefined;
    this.proven = false;
    const old = this.source;
    this.source = undefined;
    old?.close();
  }

  private withdraw() {
    this.queued?.abort();
    this.queued = undefined;
    clearTimeout(this.election);
  }

  private cancelTrailing() {
    clearTimeout(this.trailing);
    this.trailing = undefined;
  }

  private releaseLock() {
    this.withdraw();
    clearTimeout(this.hidden);
    this.cancelTrailing();
    clearTimeout(this.fallback);
    this.fallback = undefined;
    clearInterval(this.pulse);
    this.post("down");
    this.release?.();
    this.release = undefined;
  }

  private disable = () => {
    if (!this.page.shared || this.state === 2) return;
    this.page.shared = false;
    this.releaseLock();
    this.channel.close();
    if (!this.source && this.visible()) this.dial();
  };

  private suspend = () => {
    this.suspended = true;
    this.state = 0;
    this.drop();
    this.releaseLock();
  };

  private resume = () => {
    if (!this.suspended) return;
    this.suspended = false;
    if (!this.visible()) return;
    if (!this.page.shared) return this.dial();
    this.waitForProof();
    this.queue();
  };

  close() {
    if (this.state === 2) return;
    this.state = 2;
    this.drop();
    this.releaseLock();
    this.channel.close();
    this.stopWatching?.();
    this.tab.visibility.removeEventListener("resume", this.resume);
    this.tab.window.removeEventListener("pageshow", this.resume);
    this.stopSignOut();
    this.tab.visibility.removeEventListener("visibilitychange", this.change);
    this.tab.visibility.removeEventListener("freeze", this.suspend);
    this.tab.window.removeEventListener("pagehide", this.suspend);
  }

  private leave = () => {
    this.close();
    this.emit("error");
  };

  private current() {
    if (this.state === 2) return false;
    if (this.tab.holds()) return true;
    this.leave();
    return false;
  }

  private connecting() {
    this.state = 0;
    this.emit("error");
  }

  private dial = () => {
    if (!this.current() || !this.visible()) return;
    if (this.state === 1) this.connecting();
    if (this.readyState === 2) return;
    clearTimeout(this.fallback);
    this.drop();
    let s: WakeStreamLike;
    try {
      s = this.real();
    } catch {
      this.leave();
      return;
    }
    this.source = s;
    // A fresh local receipt can open a wait at dial. Its ready event proves
    // nothing to peers until the real wait answers with open, ping or sync.
    let awaitingReply = s.readyState === 1;
    for (const event of ["open", "ready", "ping", "sync", "error"] as const) {
      s.addEventListener(event, () => {
        if (this.source !== s || !this.current()) return;
        if (event === "error") {
          this.proven = false;
          if (s.readyState === 2) {
            if (!this.release) return this.leave();
            this.retryDue = wakeDelay(WAKE_STREAM_REASK_MS + Math.random() * 8000);
            this.post("ping");
          }
          this.connecting();
          return;
        }
        this.state = s.readyState;
        if (event !== "ready") awaitingReply = false;
        // A real open or sync from the source is itself a drain request, so a
        // trailing peer refresh coalesced behind it is already covered.
        if (event === "open" || event === "sync") this.cancelTrailing();
        if (awaitingReply) return this.emit(event);
        const firstProof = !this.proven && event !== "open";
        this.proven = event !== "open" && this.state === 1;
        this.emit(event);
        if (this.source !== s || !this.proven) return;
        if (event === "sync") this.sequence++;
        this.post(firstProof || event === "sync" ? "sync" : "ping");
      });
    }
  };

  private waitForProof() {
    clearTimeout(this.fallback);
    this.fallback = setTimeout(() => {
      if (!this.current() || this.release || !this.visible()) return;
      this.page.independent = true;
      this.connecting();
      this.dial();
    }, silence);
  }

  private queue = () => {
    if (!this.page.shared || !this.current() || !this.visible() || this.release || this.queued) return;
    const request = new AbortController();
    this.queued = request;
    const failed = () => {
      if (this.queued !== request || request.signal.aborted) return;
      this.queued = undefined;
      if (!this.source) this.dial();
    };
    const name = "ohmail-wait:" + this.tab.owner + ":" + this.tab.family;
    try {
      void this.locks
        .request(name, { signal: request.signal }, async () => {
          if (this.queued !== request || !this.current() || !this.visible()) return;
          this.queued = undefined;
          const held = new Promise<void>((resolve) => {
            this.release = resolve;
          });
          clearTimeout(this.fallback);
          this.page.independent = false;
          if (!this.source) this.dial();
          if (this.release)
            this.pulse = setInterval(() => {
              if (
                this.current() &&
                (this.retryDue !== undefined || (this.proven && this.source?.readyState === 1))
              )
                this.post("ping");
            }, 10_000);
          await held;
        })
        .catch(failed);
    } catch {
      failed();
    }
  };

  private change = () => {
    clearTimeout(this.hidden);
    if (this.visible()) {
      if (!this.page.shared && !this.source) return this.dial();
      // A resume out of sight cleared the wait; show it again so a stuck
      // tab does not depend on polling. A timer already armed stays armed.
      if (this.page.shared && !this.source && !this.release && this.fallback === undefined)
        this.waitForProof();
      this.queue();
      return;
    }
    this.withdraw();
    if (this.release) this.hidden = setTimeout(this.leave, 2000);
    else this.leave();
  };

  private sync = () => {
    this.trailing = undefined;
    // No release check here: a lock grant must not discard a refresh already owed.
    if (!this.current() || !this.visible()) return;
    this.last = Date.now();
    this.emit("sync");
  };

  private receive(data: unknown) {
    if (!valid(data, this.tab.owner, this.tab.family) || this.release || !this.current() || !this.visible())
      return;
    if (!this.page.shared) return;
    if (data.t === "down") {
      if (data.seq === independent) return this.disable();
      this.withdraw();
      if (!this.source) {
        this.connecting();
        this.waitForProof();
      }
      this.election = setTimeout(this.queue, Math.random() * 2000);
      return;
    }
    this.page.independent = false;
    this.drop();
    this.waitForProof();
    if (data.t === "ping" && data.seq === backingOff) {
      if (this.state === 1) this.connecting();
      return;
    }
    const opening = this.state !== 1;
    this.state = 1;
    if (opening) {
      this.emit("open");
      this.emit("ready");
    }
    // A sequence that moved in either direction can mean missed mail: sync.
    const changed = !opening && this.seen !== undefined && this.seen !== data.seq;
    this.seen = data.seq;
    if (data.t === "ping" && !changed) this.emit("ping");
    else {
      // A backwards clock correction makes the gap negative; syncing on it
      // keeps a follower from missing prompts for however long it was off.
      const elapsed = Date.now() - this.last;
      if (elapsed < 0 || elapsed >= 1000) {
        this.cancelTrailing();
        this.sync();
      } else if (!this.trailing) {
        this.trailing = setTimeout(this.sync, 1000 - elapsed);
      }
    }
  }
}
