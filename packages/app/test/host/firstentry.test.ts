import { describe, expect, it } from "vitest";
import { historyPosition } from "../../src/host/browser/history-position.js";

/** A stand-in window whose history clones what is written and what back restores, as a browser does. */
function stand(initial: unknown) {
  let state = initial;
  let length = 1;
  const writes: unknown[] = [];
  const win: {
    history: { readonly state: unknown; readonly length: number; replaceState(next: unknown): void };
    navigation?: { currentEntry: { index: number } };
  } = {
    history: {
      get state() {
        return state;
      },
      get length() {
        return length;
      },
      replaceState(next: unknown) {
        state = structuredClone(next);
        writes.push(state);
      },
    },
  };
  return {
    win,
    writes,
    seen: () => state,
    move(next: unknown, size: number) {
      state = next;
      length = size;
    },
  };
}

const markOf = (state: unknown) =>
  (state as { ohmailPosition: { sequence: string; index: number } }).ohmailPosition;

describe("the entry a back restores as a copy of its state", () => {
  it("keeps the first entry's place when back lands on a copy of the first state", () => {
    const setup = stand({ __NA: true, tree: ["mail"] });
    const position = historyPosition(setup.win as unknown as Window);
    const first = position.current();
    expect(first.index).toBe(0);
    expect(markOf(setup.seen())).toEqual({ sequence: first.sequence, index: 0 });
    const origin = structuredClone(setup.seen());

    setup.move(null, 2);
    const second = position.pushed(first);
    expect(markOf(setup.seen()).index).toBe(1);
    const pushedSecond = structuredClone(setup.seen());
    setup.move(null, 3);
    const third = position.pushed(second);
    expect(markOf(setup.seen()).index).toBe(2);
    const pushedThird = structuredClone(setup.seen());

    // Back over two entries: the original comes back as a copy, and its place must be found in it.
    setup.move(structuredClone(origin), 1);
    expect(position.arrived()).toEqual({ sequence: first.sequence, index: 0 });

    // Forward to an entry nobody knows: no mark, and no guess remembered for later.
    setup.move(structuredClone({ __NA: true, tree: ["other"] }), 1);
    const before = setup.writes.length;
    position.current();
    expect(position.arrived()).toBeNull();
    expect(setup.writes.length).toBe(before);

    setup.move(structuredClone(pushedThird), 2);
    expect(position.current().index).toBe(2);
    expect(markOf(pushedSecond).index).toBe(1);
  });

  it("writes the first mark once, keeps the page's words, and yields to the runtime's index", () => {
    const setup = stand({ __NA: true, tree: ["mail"], ohmailListVisit: "a" });
    const position = historyPosition(setup.win as unknown as Window);
    const first = position.current();
    position.current();
    expect(setup.writes.length).toBe(1);
    expect(setup.seen()).toEqual({
      __NA: true,
      tree: ["mail"],
      ohmailListVisit: "a",
      ohmailPosition: { sequence: first.sequence, index: 0 },
    });
    const origin = structuredClone(setup.seen());

    setup.move(null, 2);
    position.pushed(first);
    setup.move(origin, 2);
    expect(position.arrived()).toEqual(first);

    const before = setup.writes.length;
    setup.win.navigation = { currentEntry: { index: 4 } };
    expect(position.current()).toEqual({ sequence: "browser", index: 4 });
    expect(setup.writes.length).toBe(before);
  });
});
