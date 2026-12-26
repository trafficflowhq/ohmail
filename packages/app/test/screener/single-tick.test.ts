/** @vitest-environment jsdom */
/** The Screener's `x` is every list's: the rows, the sender open among them and the key itself, with nothing between. */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { usePickedSenders } from "../../src/screener/list/picked-senders.js";
import type { KeyBinding } from "@ohmail/app-logic/keys";

const bindings = vi.hoisted(() => ({ current: [] as readonly KeyBinding[] }));

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
}));

vi.mock("@ohmail/app-logic/keys", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/keys")>();
  return {
    ...actual,
    useOptionalKeyBindings: vi.fn((list: readonly KeyBinding[]) => {
      bindings.current = list;
    }),
  };
});

type Args = Parameters<typeof usePickedSenders>[0];

function callHere() {
  const args = {
    view: { rows: [{ id: "a" }], openId: "a", full: false, decidePicked: undefined, stand: () => undefined },
    all: { isExiting: () => false },
    segment: "waiting",
    phone: false,
    keysHere: true,
    words: {},
  } as unknown as Args;
  const { result } = renderHook(() => usePickedSenders(args));
  const press = (repeat: boolean) =>
    act(() => {
      const binding = bindings.current.find(({ chord }) => chord === "x");
      expect(binding).toBeDefined();
      binding!.run({ repeat } as KeyboardEvent);
    });
  return { press, ticked: () => result.current.selection.ids };
}

describe("the screener's pick key under a held press", () => {
  it("keeps the sender selected when the key repeats: one toggle per press", () => {
    const { press, ticked } = callHere();
    press(false);
    press(true);
    expect(ticked()).toEqual(["a"]);
  });

  it("takes a fresh press after the held one, and ticks again", () => {
    const { press, ticked } = callHere();
    press(false);
    press(true);
    press(false);
    expect(ticked()).toEqual([]);
  });
});
