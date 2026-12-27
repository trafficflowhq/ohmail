/**
 * A WOBBBLING NETWORK GETS NO FREE ROUNDS. A failing round waits its backoff (up to a minute), but a
 * return of the phone must pull once early instead of leaving "As of …" for the whole wait. The trap
 * an earlier pair of probes hit: every flapping return during that wait pulled again, so a phone
 * bouncing between networks hammered the server and skipped the backoff entirely. One early pull per
 * backoff, then the wait is sat out.
 */
import { describe, expect, it, vi } from "vitest";
import { keepDraining, type AppLifecycle, type CadenceNetwork } from "../src/net/drain-cadence";

const active: AppLifecycle = { now: () => "active", subscribe: () => () => undefined };

/** The cadence over a fake network and a deferred first round; later rounds all fail. */
function world() {
  let state = "online";
  const listeners: Array<(s: string) => void> = [];
  const network: CadenceNetwork = {
    now: () => state,
    subscribe: (l) => {
      listeners.push(l);
      return () => {
        const i = listeners.indexOf(l);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
  };
  const move = (next: string): void => {
    state = next;
    for (const l of [...listeners]) l(next);
  };
  let calls = 0;
  let release: (r: number) => void = () => undefined;
  const first = new Promise<number>((r) => {
    release = r;
  });
  const round = (): Promise<number> => {
    calls += 1;
    return calls === 1 ? first : Promise.resolve(5);
  };
  const stop = keepDraining({ round, lifecycle: active, network });
  return { move, stop, calls: () => calls, release: () => release(5) };
}

describe("the network returning during a failing wait", () => {
  it("a return during the round pulls one early round, then pairs during the wait pull nothing", async () => {
    vi.useFakeTimers({ now: new Date(0) });
    const w = world();
    try {
      await vi.advanceTimersByTimeAsync(8_000);
      expect(w.calls(), "the cadence did not start").toBe(1);
      w.move("offline");
      w.move("online");
      w.move("offline");
      w.move("online");
      expect(w.calls(), "a return during the round ran another round").toBe(1);
      w.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(w.calls(), "the return waited out the whole minute instead of one early pull").toBe(2);
      w.move("offline");
      w.move("online");
      w.move("offline");
      w.move("online");
      await vi.advanceTimersByTimeAsync(59_999);
      expect(w.calls(), "a pair during the armed wait bypassed it").toBe(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(w.calls(), "the armed wait did not fire").toBe(3);
    } finally {
      w.stop();
      vi.useRealTimers();
    }
  });

  it("with no network change a failing round still waits the full backoff", async () => {
    vi.useFakeTimers({ now: new Date(0) });
    const w = world();
    try {
      await vi.advanceTimersByTimeAsync(8_000);
      expect(w.calls()).toBe(1);
      w.release();
      await vi.advanceTimersByTimeAsync(0);
      expect(w.calls(), "a settled failure pulled again at once").toBe(1);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(w.calls(), "the failure wait ended early").toBe(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(w.calls(), "the armed wait did not fire").toBe(2);
    } finally {
      w.stop();
      vi.useRealTimers();
    }
  });
});