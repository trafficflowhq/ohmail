/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import type { LayoutPlan, Route } from "../../src/frame/contract.js";
import { useGlass } from "../../src/frame/glass.js";

// Back on a one-column search page closes Search, instead of letting the app leave.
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
      route: { place: "search", sub: null, open: null, stage: null, words: { q: "tea" } } as Route,
      plan: { device: "phone", columns: 1, pointer: "coarse" } as LayoutPlan,
      commands: {
        go: vi.fn(),
        open: vi.fn(),
        rail: vi.fn(),
        closeAddress: vi.fn(),
        closeSearch: vi.fn(),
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
  ground.frame.route = { place: "search", sub: null, open: null, stage: null, words: { q: "tea" } };
  ground.frame.plan = { device: "phone", columns: 1, pointer: "coarse" };
  for (const name of ["go", "open", "rail", "closeAddress", "closeSearch"] as const) {
    ground.frame.commands[name].mockClear();
  }
});

describe("the system's back on a one-column search page", () => {
  it("closes Search where the page's Close stands", () => {
    const hook = renderHook(() => useGlass(drawn));
    hook.rerender();
    expect(press()).toBe(true);
    expect(ground.frame.commands.closeSearch).toHaveBeenCalledTimes(1);
    expect(ground.frame.commands.closeAddress).not.toHaveBeenCalled();
    expect(ground.frame.commands.go).not.toHaveBeenCalled();
    expect(ground.frame.commands.open).not.toHaveBeenCalled();
  });

  it("closes the open letter first and leaves the search standing", () => {
    const hook = renderHook(() => useGlass(drawn));
    ground.frame.route = { ...ground.frame.route, open: "m" };
    hook.rerender();
    expect(press()).toBe(true);
    expect(ground.frame.commands.open).toHaveBeenCalledTimes(1);
    expect(ground.frame.commands.open).toHaveBeenCalledWith(null);
    expect(ground.frame.commands.closeSearch).not.toHaveBeenCalled();
  });

  it("leaves a two-column window's search alone", () => {
    const hook = renderHook(() => useGlass(drawn));
    ground.frame.plan = { ...ground.frame.plan, columns: 2 };
    hook.rerender();
    expect(press()).toBe(false);
    expect(ground.frame.commands.closeSearch).not.toHaveBeenCalled();
    expect(ground.frame.commands.closeAddress).not.toHaveBeenCalled();
    expect(ground.frame.commands.go).not.toHaveBeenCalled();
    expect(ground.frame.commands.open).not.toHaveBeenCalled();
  });
});
