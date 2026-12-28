/**
 * Every native launch happens while this app is in front, even when the handoff outlasted the turn in front.
 */
import { describe, expect, it } from "vitest";
import { switchSender, type SenderDeps } from "../src/switch/sender";
import type { SwitchNative } from "../src/switch/switch-port";

const ID = "11111111-1111-1111-1111-111111111111";

function nativeDouble() {
  const opened: Record<string, string>[] = [];
  const native: SwitchNative = {
    appId: "app.ohmail",
    otherState: () => "here",
    open: async (fields) => (opened.push({ ...fields }), true),
    openStore: async () => true,
    takeArrival: async () => null,
    addListener: () => ({ remove() {} }),
  };
  return { native, opened };
}

function depsWithFront() {
  const { native, opened } = nativeDouble();
  let front = true;
  let resolveDigest: ((value: string | null) => void) | null = null;
  const digest = new Promise<string | null>((resolve) => {
    resolveDigest = resolve;
  });
  const deps: SenderDeps = {
    app: "ohmail",
    native,
    inFront: () => front,
    now: () => 10_000,
    digest: () => digest,
  };
  return { sender: switchSender(deps), opened, setFront: (value: boolean) => (front = value), resolve: resolveDigest! };
}

describe("the switch holds its front until the launch", () => {
  it("leaving the front while the handoff runs opens nothing", async () => {
    const { sender, opened, setFront, resolve } = depsWithFront();
    const pressing = sender.open({ to: "event", id: ID });
    await Promise.resolve();
    setFront(false);
    resolve(null);
    expect(await pressing).toEqual({ refused: "notReady" });
    expect(opened).toHaveLength(0);
  });

  it("staying in front through the handoff opens the event", async () => {
    const { sender, opened, resolve } = depsWithFront();
    const pressing = sender.open({ to: "event", id: ID });
    resolve(null);
    expect(await pressing).toBe("opened");
    expect(opened).toEqual([{ v: "1", k: "open", p: `event:${ID}` }]);
  });
});