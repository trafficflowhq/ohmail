/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import type { LayoutPlan, Route } from "../../src/frame/contract.js";
import { useGlass } from "../../src/frame/glass.js";

// On a folded phone one calendar search with the agenda beside it must still return to the calendar.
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
  const routeWith = (panel: string): Route =>
    ({ place: "calsearch", sub: "2026-12-27", open: null, stage: null, words: { q: "tea", panel } }) as Route;
  return {
    back,
    routeWith,
    frame: {
      route: routeWith("agenda"),
      plan: { device: "fold", columns: 2, pointer: "coarse" } as LayoutPlan,
      commands: {
        go: vi.fn(),
        open: vi.fn(),
        rail: vi.fn(),
        closeAddress: vi.fn(),
        closeSearch: vi.fn(),
        switchProduct: vi.fn(),
      },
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

const commands = ["go", "open", "rail", "closeAddress", "closeSearch", "switchProduct"] as const;

function clearSpies() {
  for (const name of commands) ground.frame.commands[name].mockClear();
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
  ground.frame.route = ground.routeWith("agenda");
  ground.frame.plan = { device: "fold", columns: 2, pointer: "coarse" };
  clearSpies();
});

describe("the system's back after folding onto one column", () => {
  it("returns to the calendar even with the agenda panel word", () => {
    const hook = renderHook(() => useGlass(drawn));
    ground.frame.plan = { device: "phone", columns: 1, pointer: "coarse" };
    hook.rerender();
    clearSpies();
    expect(press()).toBe(true);
    expect(ground.frame.commands.switchProduct).toHaveBeenCalledTimes(1);
    expect(ground.frame.commands.switchProduct).toHaveBeenCalledWith("cal");
  });

  it("leaves a panel the phone can hold to the shell", () => {
    ground.frame.route = ground.routeWith("invitations");
    const hook = renderHook(() => useGlass(drawn));
    ground.frame.plan = { device: "phone", columns: 1, pointer: "coarse" };
    hook.rerender();
    clearSpies();
    expect(press()).toBe(false);
    expect(ground.frame.commands.switchProduct).not.toHaveBeenCalled();
  });
});
