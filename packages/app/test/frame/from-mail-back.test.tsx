/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RefObject } from "react";
import type { LayoutPlan, Route } from "../../src/frame/contract.js";
import { useGlass } from "../../src/frame/glass.js";

// Back on the calendar's from-mail list on a one-column phone returns to the calendar instead of leaving.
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
  const frommail = () => ({ place: "frommail", sub: null, open: null, stage: null, words: {} }) as Route;
  return {
    back,
    frommail,
    frame: {
      route: frommail(),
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
const names = ["go", "open", "rail", "closeAddress", "closeSearch", "switchProduct"] as const;

function press() {
  let took = false;
  act(() => {
    took = ground.back.callback?.() ?? false;
  });
  return took;
}

afterEach(() => {
  cleanup();
  ground.frame.route = ground.frommail();
  ground.frame.plan = { device: "phone", columns: 1, pointer: "coarse" };
  for (const name of names) ground.frame.commands[name].mockClear();
});

describe("the system's back on the calendar's from-mail list", () => {
  it("returns to the calendar product on a bare one-column phone list", () => {
    const hook = renderHook(() => useGlass(drawn));
    hook.rerender();
    expect(press()).toBe(true);
    expect(ground.frame.commands.switchProduct).toHaveBeenCalledTimes(1);
    expect(ground.frame.commands.switchProduct).toHaveBeenCalledWith("cal");
    expect(ground.frame.commands.go).not.toHaveBeenCalled();
    expect(ground.frame.commands.open).not.toHaveBeenCalled();
  });

  it("closes an open item first and leaves a two-column window alone", () => {
    const hook = renderHook(() => useGlass(drawn));
    ground.frame.route = { ...ground.frommail(), open: "letter-under-one-tag" };
    hook.rerender();
    for (const name of names) ground.frame.commands[name].mockClear();
    expect(press()).toBe(true);
    expect(ground.frame.commands.open).toHaveBeenCalledWith(null);
    expect(ground.frame.commands.switchProduct).not.toHaveBeenCalled();
    for (const name of names) ground.frame.commands[name].mockClear();
    ground.frame.route = ground.frommail();
    ground.frame.plan = { ...ground.frame.plan, columns: 2 };
    hook.rerender();
    expect(press()).toBe(false);
    expect(ground.frame.commands.open).not.toHaveBeenCalled();
    expect(ground.frame.commands.switchProduct).not.toHaveBeenCalled();
  });
});
