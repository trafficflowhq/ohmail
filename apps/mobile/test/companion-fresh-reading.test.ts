/**
 * THE OTHER APP AFTER A LATE PHONE ANSWER: a fresh native reading while the switch press is still open
 * keeps the installed calendar available, while an untouched press still says the app is gone.
 */
import { describe, expect, it } from "vitest";
import type { ShellEvent } from "../src/shell/bridge-kinds";
import type { Bridge } from "../web/src/bridge";
import { otherAppDoor } from "../web/src/other-app";

function deferredBridge() {
  const listeners = new Set<(e: ShellEvent) => void>();
  let release: (answer: { went: "opened" | "absent" }) => void = () => {};
  const answers = new Promise<{ went: "opened" | "absent" }>((resolve) => {
    release = resolve;
  });
  const bridge = {
    request: () => answers,
    on: (handle: (e: ShellEvent) => void) => (listeners.add(handle), () => listeners.delete(handle)),
  } as unknown as Bridge;
  const send = (e: ShellEvent) => {
    for (const l of listeners) l(e);
  };
  return { bridge, send, resolve: () => release({ went: "absent" }) };
}

describe("the other app after a late answer", () => {
  it("keeps the installed calendar when native reads it here while the press is open", async () => {
    const { bridge, send, resolve } = deferredBridge();
    const door = otherAppDoor(bridge, { app: "ohmail", other: "here" });
    let told = 0;
    door.state.subscribe(() => {
      told += 1;
    });
    const pressing = door.open({ to: "last" });
    send({ type: "other", state: "here" });
    resolve();
    expect(await pressing).toBe("absent");
    expect(door.state.read()).toBe("here");
    expect(told).toBe(0);
  });

  it("still takes the press as absent when no reading came between", async () => {
    const { bridge, resolve } = deferredBridge();
    const door = otherAppDoor(bridge, { app: "ohmail", other: "here" });
    let told = 0;
    door.state.subscribe(() => {
      told += 1;
    });
    const pressing = door.open({ to: "last" });
    resolve();
    expect(await pressing).toBe("absent");
    expect(door.state.read()).toBe("absent");
    expect(told).toBe(1);
  });
});