/**
 * A held key must not run its action twice: one keydown and the browser's auto-repeat must reach the
 * registry as one press for the chords that change the whole selection.
 */
import { describe, expect, it, vi } from "vitest";
import { ohboxKeys } from "../../src/ohbox/keys.js";

const a = { id: "a" };

function bindingsFor() {
  const chooseAll = vi.fn();
  const togglePick = vi.fn();
  const extendPick = vi.fn();
  const step = { disabled: false, run: () => undefined, label: "step" };
  const parts = {
    t: (key: string) => key,
    stepDown: step,
    stepUp: step,
    order: ["a"],
    selected: a,
    picked: new Set<string>(),
    chooseAll,
    togglePick,
    extendPick,
  };
  const bindings = ohboxKeys(parts as unknown as Parameters<typeof ohboxKeys>[0]);
  return { bindings, chooseAll, togglePick, extendPick };
}

const press = (repeat: boolean) => ({ repeat }) as KeyboardEvent;

describe("a held pick key", () => {
  it("runs choose-all once for the fresh press and not for the repeat", () => {
    const { bindings, chooseAll } = bindingsFor();
    const run = bindings.find((b) => b.chord === "mod+a");
    expect(run).toBeDefined();
    run?.run(press(false));
    run?.run(press(true));
    expect(chooseAll).toHaveBeenCalledTimes(1);
    run?.run(press(false));
    expect(chooseAll).toHaveBeenCalledTimes(2);
  });

  it("toggles the pick once for the fresh press and not for the repeat", () => {
    const { bindings, togglePick } = bindingsFor();
    const run = bindings.find((b) => b.chord === "x");
    expect(run).toBeDefined();
    run?.run(press(false));
    run?.run(press(true));
    expect(togglePick).toHaveBeenCalledTimes(1);
    expect(togglePick).toHaveBeenCalledWith("a");
    run?.run(press(false));
    expect(togglePick).toHaveBeenCalledTimes(2);
  });

  it("still extends on the held extend chord", () => {
    const { bindings, extendPick } = bindingsFor();
    const run = bindings.find((b) => b.chord === "shift+ArrowDown");
    expect(run).toBeDefined();
    run?.run(press(true));
    expect(extendPick).toHaveBeenCalledTimes(1);
    expect(extendPick).toHaveBeenCalledWith(1);
  });
});
