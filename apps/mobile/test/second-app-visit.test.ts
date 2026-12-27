/**
 * THE OTHER APP WHEN TWO PRESSES OVERLAP: a later press opening the app must keep the here reading, even when an
 * earlier press answers absent afterwards; the newest press alone may still say the app is gone.
 */
import { describe, expect, it } from "vitest";
import type { ShellEvent } from "../src/shell/bridge-kinds";
import type { Bridge } from "../web/src/bridge";
import { otherAppDoor } from "../web/src/other-app";

function deferredBridge() {
  const listeners = new Set<(e: ShellEvent) => void>();
  const releases: ((answer: { went: "opened" | "absent" }) => void)[] = [];
  const bridge = {
    request: () => new Promise<{ went: "opened" | "absent" }>((resolve) => releases.push(resolve)),
    on: (handle: (e: ShellEvent) => void) => (listeners.add(handle), () => listeners.delete(handle)),
  } as unknown as Bridge;
  return { bridge, releases };
}

describe("the other app when two presses overlap", () => {
  it("keeps the here reading when a later press opened and an earlier one answers absent", async () => {
    const { bridge, releases } = deferredBridge();
    const door = otherAppDoor(bridge, { app: "ohmail", other: "here" });
    let told = 0;
    door.state.subscribe(() => {
      told += 1;
    });
    const first = door.open({ to: "last" });
    const second = door.open({ to: "last" });
    releases[1]({ went: "opened" });
    releases[0]({ went: "absent" });
    expect(await second).toBe("opened");
    expect(await first).toBe("absent");
    expect(door.state.read()).toBe("here");
    expect(told).toBe(0);
  });

  it("lets the newest press alone say the app is gone when the older one had opened", async () => {
    const { bridge, releases } = deferredBridge();
    const door = otherAppDoor(bridge, { app: "ohmail", other: "here" });
    let told = 0;
    door.state.subscribe(() => {
      told += 1;
    });
    const first = door.open({ to: "last" });
    const second = door.open({ to: "last" });
    releases[1]({ went: "absent" });
    releases[0]({ went: "opened" });
    expect(await second).toBe("absent");
    expect(await first).toBe("opened");
    expect(door.state.read()).toBe("absent");
    expect(told).toBe(1);
  });
});