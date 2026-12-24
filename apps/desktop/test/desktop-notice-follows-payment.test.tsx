/** @vitest-environment jsdom */
/**
 * THE DESKTOP'S NOTICE FOLLOWS THE PAYMENT. A window that says "Trial ended" or "Payment failed" asks the account
 * again on every return to it: a person pays in the browser, comes back within minutes, and the notice is gone.
 * A window with nothing to say keeps the quiet floor of a quarter of an hour, and asks on no clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

let answer: unknown;
let asked = 0;
vi.mock("../src/bridge-fetch.js", async () => ({
  ...(await vi.importActual<object>("../src/bridge-fetch.js")),
  bridgeFetch: async () => {
    asked += 1;
    return new Response(JSON.stringify(answer), { status: 200 });
  },
}));

import { standingSaid } from "@ohmail/app/frame";
import { useDesktopManageOffer } from "../src/DesktopSubscription.js";

const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 23, 8);
const until = new Date(START + 3 * 60 * MINUTE).toISOString();
const account = (lifecycle: Record<string, unknown>) => ({ metered: true, access: "open", lifecycle });
const PAID = account({ state: "active" });
const flush = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

/** The window's account read, mounted on `first`; `back(minutes)` is a return to the window that long after. */
async function windowOn(first: unknown) {
  answer = first;
  const { result } = renderHook(() => useDesktopManageOffer(true, "a-mailbox"));
  await flush();
  return {
    says: () => standingSaid(result.current.planFacts)?.kind ?? null,
    back: async (minutes: number) => {
      vi.setSystemTime(new Date(Date.now() + minutes * MINUTE));
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      await flush();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(START));
  asked = 0;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a person pays in the browser and comes back to the desktop window", () => {
  it.each([
    ["the day after a trial's end", { state: "grace", graceUntil: until }, "grace"],
    ["a failed payment", { state: "past_due", graceUntil: until }, "payment"],
  ])("%s: a return three minutes later asks, and the notice is gone", async (_name, lifecycle, kind) => {
    const w = await windowOn(account(lifecycle));
    expect(w.says()).toBe(kind);
    expect(asked).toBe(1);
    answer = PAID;
    await w.back(3);
    expect(asked).toBe(2);
    expect(w.says()).toBeNull();
  });

  it("the last two days of a trial: a return three minutes after subscribing asks, and the notice is gone", async () => {
    const ends = new Date(START + 30 * 60 * MINUTE).toISOString();
    const w = await windowOn(account({ state: "trialing", trialEndsAt: ends }));
    expect(w.says()).toBe("trial");
    answer = PAID;
    await w.back(3);
    expect(asked).toBe(2);
    expect(w.says()).toBeNull();
  });

  it("a trial with more than two days left says nothing and keeps the quiet floor, until its last two days begin", async () => {
    // Two days and ten minutes left: no notice, and a return after three minutes asks nothing.
    const ends = new Date(START + (48 * 60 + 10) * MINUTE).toISOString();
    const w = await windowOn(account({ state: "trialing", trialEndsAt: ends }));
    expect(w.says()).toBeNull();
    await w.back(3);
    expect(asked).toBe(1);
    // Eight minutes on the trial is inside its last two days: the notice stands, and the next return asks.
    await w.back(8);
    expect(w.says()).toBe("trial");
    expect(asked).toBe(2);
  });

  it("a window with nothing to say keeps its quiet floor: no ask after three or fourteen minutes, one after sixteen", async () => {
    const w = await windowOn(PAID);
    expect(asked).toBe(1);
    await w.back(3);
    await w.back(11);
    expect(asked).toBe(1);
    await w.back(2);
    expect(asked).toBe(2);
  });

  it("once paid, the window is quiet again: the next return inside the floor asks nothing", async () => {
    const w = await windowOn(account({ state: "grace", graceUntil: until }));
    answer = PAID;
    await w.back(3);
    expect(asked).toBe(2);
    await w.back(3);
    expect(asked).toBe(2);
  });
});
