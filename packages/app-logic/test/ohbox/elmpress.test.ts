/**
 * A held mark key must not mark the next letter: a cursor move plus the browser's auto-repeat used
 * to run the mark on the letter under the new cursor. One press marks once, for both mark chords.
 */
import { describe, expect, it, vi } from "vitest";
import { ohboxKeys } from "../../src/ohbox/keys.js";

const a = { id: "a" };
const b = { id: "b" };

function bindingsFor(selected: { id: string }) {
  const stepDown = vi.fn();
  const markUnread = vi.fn();
  const markConversationRead = vi.fn();
  const parts = {
    t: (key: string) => key,
    stepDown: { disabled: false, run: stepDown, label: "step" },
    stepUp: { disabled: false, run: vi.fn(), label: "step" },
    order: ["a", "b"],
    selected,
    picked: new Set<string>(),
    markUnread,
    markConversationRead,
  };
  const bindings = ohboxKeys(parts as unknown as Parameters<typeof ohboxKeys>[0]);
  return { bindings, stepDown, markUnread, markConversationRead };
}

const find = (bindings: ReturnType<typeof bindingsFor>["bindings"], chord: string) =>
  bindings.find((binding) => binding.chord === chord);
const press = (repeat: boolean) => ({ repeat }) as KeyboardEvent;

describe("a held mark key at the cursor", () => {
  it.each([
    ["u", "markUnread"],
    ["shift+i", "markConversationRead"],
  ] as const)("marks only the letter of the fresh press on %s", (chord, spyName) => {
    const first = bindingsFor(a);
    const runA = find(first.bindings, chord);
    expect(runA).toBeDefined();
    runA?.run(press(false));

    const second = bindingsFor(b);
    const runB = find(second.bindings, chord);
    expect(runB).toBeDefined();
    runB?.run(press(true));

    const firstSpy = first[spyName];
    const secondSpy = second[spyName];
    expect(firstSpy).toHaveBeenCalledTimes(1);
    expect(firstSpy).toHaveBeenCalledWith(a);
    expect(secondSpy).not.toHaveBeenCalled();

    runB?.run(press(false));
    expect(secondSpy).toHaveBeenCalledTimes(1);
    expect(secondSpy).toHaveBeenCalledWith(b);
  });

  it("a held move key still steps on the repeat", () => {
    const { bindings, stepDown } = bindingsFor(a);
    const run = find(bindings, "j");
    expect(run).toBeDefined();
    run?.run(press(true));
    expect(stepDown).toHaveBeenCalledTimes(1);
  });
});
