/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import type { LayoutPlan, Route } from "../../src/frame/contract.js";
import { useGlass } from "../../src/frame/glass.js";

// Back on a one-column calendar search returns to the calendar instead of letting the app leave.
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
  const search = () =>
    ({ place: "calsearch", sub: "2026-12-27", open: null, stage: null, words: { q: "Review" } }) as Route;
  return {
    back,
    search,
    frame: {
      route: search(),
      plan: { device: "phone", columns: 1, pointer: "coarse" } as LayoutPlan,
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

function press() {
  let took = false;
  act(() => {
    took = ground.back.callback?.() ?? false;
  });
  return took;
}

afterEach(() => {
  cleanup();
  ground.frame.route = ground.search();
  ground.frame.plan = { device: "phone", columns: 1, pointer: "coarse" };
  for (const name of ["go", "open", "rail", "closeAddress", "closeSearch", "switchProduct"] as const) {
    ground.frame.commands[name].mockClear();
  }
});

describe("the system's back on a one-column calendar search", () => {
  it("returns to the calendar product instead of leaving the app", () => {
    const hook = renderHook(() => useGlass(drawn));
    hook.rerender();
    expect(press()).toBe(true);
    expect(ground.frame.commands.switchProduct).toHaveBeenCalledTimes(1);
    expect(ground.frame.commands.switchProduct).toHaveBeenCalledWith("cal");
    expect(ground.frame.commands.closeSearch).not.toHaveBeenCalled();
    expect(ground.frame.commands.closeAddress).not.toHaveBeenCalled();
    expect(ground.frame.commands.go).not.toHaveBeenCalled();
    expect(ground.frame.commands.open).not.toHaveBeenCalled();
  });

  it("leaves a two-column window's calendar search alone", () => {
    const hook = renderHook(() => useGlass(drawn));
    ground.frame.plan = { ...ground.frame.plan, columns: 2 };
    hook.rerender();
    for (const name of ["go", "open", "rail", "closeAddress", "closeSearch", "switchProduct"] as const) {
      ground.frame.commands[name].mockClear();
    }
    expect(press()).toBe(false);
    expect(ground.frame.commands.switchProduct).not.toHaveBeenCalled();
    expect(ground.frame.commands.closeSearch).not.toHaveBeenCalled();
    expect(ground.frame.commands.closeAddress).not.toHaveBeenCalled();
    cleanup();
  });
});
