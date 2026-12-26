import { describe, expect, it, vi } from "vitest";
/* Aliased so the lint rule does not read this plain double call as a hook in a component. */
import { usePickedSenders as pickSenders } from "../../src/screener/list/picked-senders.js";
import type { KeyBinding } from "@ohmail/app-logic/keys";

const doubles = vi.hoisted(() => {
  const onPress = vi.fn();
  const selection = {
    ids: [] as readonly string[],
    active: false,
    rowProps: () => ({ selection: { onPress } }),
  };
  const bindings: { current: readonly KeyBinding[] } = { current: [] };
  return { onPress, selection, bindings };
});

vi.mock("../../src/place-list/use-row-selection.js", () => ({
  useRowSelection: () => doubles.selection,
}));

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));

vi.mock("@ohmail/app-logic/keys", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/keys")>();
  return {
    ...actual,
    useOptionalKeyBindings: vi.fn((list: readonly KeyBinding[]) => {
      doubles.bindings.current = list;
    }),
  };
});

vi.mock("../../src/screener/sender/Kept.js", () => ({
  keptVerbs: vi.fn(() => [] as unknown[]),
}));

type Args = Parameters<typeof pickSenders>[0];

function callHere(): void {
  doubles.onPress.mockClear();
  pickSenders({
    view: { rows: [{ id: "a" }], openId: "a", full: false, decidePicked: undefined },
    all: {},
    segment: "waiting",
    phone: false,
    keysHere: true,
    words: {},
  } as unknown as Args);
}

function pickBinding(): KeyBinding {
  const binding = doubles.bindings.current.find(({ chord }) => chord === "x");
  expect(binding).toBeDefined();
  return binding as KeyBinding;
}

describe("the screener's pick key under a held press", () => {
  it("keeps the sender selected when the key repeats: one toggle per press", () => {
    callHere();
    const { run } = pickBinding();
    run?.({ repeat: false } as KeyboardEvent);
    run?.({ repeat: true } as KeyboardEvent);
    expect(doubles.onPress).toHaveBeenCalledTimes(1);
    expect(doubles.onPress).toHaveBeenCalledWith(false);
  });

  it("takes a fresh press after the held one, and ticks again", () => {
    callHere();
    const { run } = pickBinding();
    run?.({ repeat: false } as KeyboardEvent);
    run?.({ repeat: true } as KeyboardEvent);
    run?.({ repeat: false } as KeyboardEvent);
    expect(doubles.onPress).toHaveBeenCalledTimes(2);
    expect(doubles.onPress).toHaveBeenNthCalledWith(1, false);
    expect(doubles.onPress).toHaveBeenNthCalledWith(2, false);
  });
});
