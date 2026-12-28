/**
 * ONE PHONE EVENT, ONE HEARING: a listener that renews its subscription while being told an event is not told
 * that same event a second time. The wake, the companion's state and the appearance each deliver once.
 */
import { describe, expect, it } from "vitest";
import type { ShellEvent } from "../src/shell/bridge-kinds";
import { systemAppearance } from "../web/src/appearance";
import { createBridge } from "../web/src/bridge";
import { otherAppDoor } from "../web/src/other-app";
import type { PagePort } from "../web/src/port";

let push: ((text: string) => void) | undefined;
const port: PagePort = {
  post: () => {},
  listen: (take) => {
    push = take;
    return () => {
      push = undefined;
    };
  },
};
const bridge = createBridge(port, "one");
const say = (event: object): void => push?.(JSON.stringify({ epoch: "one", ...event }));

describe("each phone event once when a listener reconnects", () => {
  it("a wake reaches the same listener once when it renews inside its own delivery", () => {
    const seen: string[] = [];
    let renewing = true;
    let off: () => void = () => {};
    const handle = (e: ShellEvent) => {
      if (e.type !== "wake") return;
      seen.push(e.why);
      // Renew on the first call only, so a doubled delivery cannot renew forever.
      if (renewing) {
        renewing = false;
        off();
        off = bridge.on(handle);
      }
    };
    off = bridge.on(handle);
    say({ type: "wake", why: "foreground" });
    expect(seen).toEqual(["foreground"]);
    say({ type: "wake", why: "push" });
    expect(seen).toEqual(["foreground", "push"]);
    off();
  });

  it("companion state and appearance call their subscriber once per change and not for a repeat", () => {
    const door = otherAppDoor(bridge, { app: "ohmail", other: "here" });
    const appearance = systemAppearance({} as Window, bridge);
    let stateCalls = 0;
    let renewingState = true;
    let offState: () => void = () => {};
    const stateChanged = () => {
      stateCalls += 1;
      if (renewingState) {
        renewingState = false;
        offState();
        offState = door.state.subscribe(stateChanged);
      }
    };
    offState = door.state.subscribe(stateChanged);
    let schemeCalls = 0;
    let renewingScheme = true;
    let offScheme: () => void = () => {};
    const schemeChanged = () => {
      schemeCalls += 1;
      if (renewingScheme) {
        renewingScheme = false;
        offScheme();
        offScheme = appearance.subscribe(schemeChanged);
      }
    };
    offScheme = appearance.subscribe(schemeChanged);
    say({ type: "other", state: "absent" });
    say({ type: "appearance", scheme: "dark" });
    expect(stateCalls).toBe(1);
    expect(schemeCalls).toBe(1);
    expect(door.state.read()).toBe("absent");
    expect(appearance.read()).toEqual({ face: "paper", scheme: "dark" });
    say({ type: "other", state: "absent" });
    say({ type: "appearance", scheme: "dark" });
    expect(stateCalls).toBe(1);
    expect(schemeCalls).toBe(1);
    offState();
    offScheme();
  });
});