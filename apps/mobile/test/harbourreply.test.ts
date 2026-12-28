import { afterEach, describe, expect, test, vi } from "vitest";
import { BridgeRefused, createChannel, type Envelope } from "../web/src/channel";
import { pagePort } from "../web/src/port";

/** The identity envelope, as the sister test uses it. */
const envelope: Envelope = {
  ask: (ask) => ask,
  answer: (message) => message,
};

/** Timers we can watch: the deadline handle can be fired, and clears are counted. */
function watchTimers() {
  const state = { fired: false };
  const cleared = vi.fn();
  const timers = {
    setTimeout: (fn: () => void, _ms: number) => {
      return () => {
        state.fired = true;
        fn();
      };
    },
    clearTimeout: cleared,
  };
  return { timers, cleared, state };
}

function stubIos(postMessage: (text: string) => void | Promise<unknown>): void {
  vi.stubGlobal("webkit", { messageHandlers: { ohmailShell: { postMessage } } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as { __ohmailShell?: (m: string) => void }).__ohmailShell;
});

describe("a request whose delivery fails", () => {
  test("a rejected post retires the request as unreachable", async () => {
    const gone = Promise.reject(new Error("gone"));
    gone.catch(() => undefined);
    stubIos(() => gone);
    const { timers, cleared, state } = watchTimers();
    const channel = createChannel(pagePort()!, "one", envelope, timers);
    const seen: unknown[] = [];
    const wait = channel.request("act", {}).catch((e: unknown) => {
      seen.push(e);
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(seen.length).toBe(1);
    expect(seen[0]).toBeInstanceOf(BridgeRefused);
    expect((seen[0] as BridgeRefused).refused).toBe("unreachable");
    expect(cleared).toHaveBeenCalledTimes(1);
    expect(state.fired).toBe(false);
    await wait;
  });

  test("a throw from the post ends the request the same way", async () => {
    stubIos(() => {
      throw new Error("gone");
    });
    const { timers, cleared, state } = watchTimers();
    const channel = createChannel(pagePort()!, "one", envelope, timers);
    const seen: unknown[] = [];
    const wait = channel.request("act", {}).catch((e: unknown) => {
      seen.push(e);
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(seen.length).toBe(1);
    expect(seen[0]).toBeInstanceOf(BridgeRefused);
    expect((seen[0] as BridgeRefused).refused).toBe("unreachable");
    expect(cleared).toHaveBeenCalledTimes(1);
    expect(state.fired).toBe(false);
    await wait;
  });

  test("a rejection after the answer arrived is ignored", async () => {
    let drop: (e: Error) => void = () => undefined;
    const late = new Promise<unknown>((_, reject) => {
      drop = reject;
    });
    late.catch(() => undefined);
    stubIos(() => late);
    const { timers, cleared, state } = watchTimers();
    const channel = createChannel(pagePort()!, "one", envelope, timers);
    const answer = channel.request("act", {});
    const shell = (globalThis as { __ohmailShell?: (m: string) => void }).__ohmailShell;
    shell?.(JSON.stringify({ epoch: "one", id: 1, ok: true }));
    drop(new Error("gone"));
    await Promise.resolve();
    await Promise.resolve();
    expect(await answer).toEqual({ epoch: "one", id: 1, ok: true });
    expect(cleared).toHaveBeenCalledTimes(1);
    expect(state.fired).toBe(false);
  });
});