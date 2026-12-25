/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import type { LayoutPlan, Route } from "../../src/frame/contract.js";
import { useGlass } from "../../src/frame/glass.js";

// Back on a one-column Settings place walks back to the menu first, instead of letting the app leave.
const ground = vi.hoisted(() => {
  const back = {
    callback: null as null | (() => boolean),
    subscribe: (handle: () => boolean) => {
      back.callback = handle;
      return () => {
        back.callback = null;
      };
    },
  };
  const facts = { pointer: "coarse" as const };
  return {
    back,
    frame: {
      route: { place: "settings", sub: null, open: null, stage: null, words: {} } as Route,
      plan: { device: "phone", columns: 1, pointer: "coarse" } as LayoutPlan,
      commands: { go: vi.fn(), open: vi.fn(), rail: vi.fn() },
      host: {
        device: {
          window: { read: () => facts, subscribe: () => () => undefined },
          address: {},
        },
        signals: { insets: "none", keyboard: "none", posture: "none", back },
      },
    },
  };
});
vi.mock("../../src/frame/commands.js", () => ({
  useRailOpen: () => [false],
  useFrame: () => ground.frame,
}));

const drawn: RefObject<HTMLElement | null> = { current: null };

function show(place: Route["place"], sub: string | null, open: string | null, columns: 1 | 2) {
  ground.frame.route = { place, sub, open, stage: null, words: {} };
  ground.frame.plan = { ...ground.frame.plan, columns };
}

function press() {
  let took = false;
  act(() => {
    took = ground.back.callback?.() ?? false;
  });
  return took;
}

afterEach(() => {
  cleanup();
  ground.frame.commands.go.mockClear();
  ground.frame.commands.open.mockClear();
});

describe("the system's back on a one-column settings place", () => {
  it("takes a section back to its menu, on Settings and on the calendar's alike", () => {
    const hook = renderHook(() => useGlass(drawn));
    show("settings", "general", null, 1);
    hook.rerender();
    expect(press()).toBe(true);
    expect(ground.frame.commands.go).toHaveBeenCalledTimes(1);
    expect(ground.frame.commands.go).toHaveBeenCalledWith({ place: "settings", sub: null });

    ground.frame.commands.go.mockClear();
    show("calsettings", "calaccounts", null, 1);
    hook.rerender();
    expect(press()).toBe(true);
    expect(ground.frame.commands.go).toHaveBeenCalledTimes(1);
    expect(ground.frame.commands.go).toHaveBeenCalledWith({ place: "calsettings", sub: null });
  });

  it("lets the app leave where the menu already rests, two columns stand, or no letter is open", () => {
    const hook = renderHook(() => useGlass(drawn));
    show("settings", null, null, 1);
    hook.rerender();
    expect(press()).toBe(false);

    show("settings", "general", null, 2);
    hook.rerender();
    expect(press()).toBe(false);
    expect(ground.frame.commands.go).not.toHaveBeenCalled();

    show("ohbox", null, "m1", 1);
    hook.rerender();
    expect(press()).toBe(true);
    expect(ground.frame.commands.open).toHaveBeenCalledWith(null);
  });
});
