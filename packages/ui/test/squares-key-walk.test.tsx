/** @vitest-environment jsdom */
/**
 * THE CONVERSATION's SQUARES, READ BY KEYBOARD AS EARLIER LETTERS ARRIVE. The reader steps to another square and
 * a page of older mail lands before Enter: the roving set is keyed by message id, so the stop and the focus follow
 * a letter when a square is prepended, the tab stop moves with it, the ring moves with the jump, and Enter or Space
 * opens the letter under the focus — not the place that letter used to stand.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReadSquares, type SquareKind } from "../src/mail/index.js";

afterEach(cleanup);

const square = (name: string) => screen.getByRole("button", { name });
const stops = () => screen.getAllByRole("button").filter((b) => b.tabIndex === 0);
const rings = () =>
  screen
    .getAllByRole("button")
    .filter((b) => b.getAttribute("aria-current") === "true")
    .map((b) => b.getAttribute("aria-label"));

/** The walk's draws: the counter restarts at each seed, one draw per step. */
const seeded = (seed: number) => {
  let x = seed;
  return (n: number) => {
    x = (Math.imul(1664525, x) + 1013904223) >>> 0;
    return Math.floor((x / 4294967296) * n);
  };
};

const ACTIONS = ["up", "down", "home", "end", "prepend", "enter", "space"] as const;
const WORDS = [
  "cedar",
  "dune",
  "ember",
  "fennel",
  "grove",
  "harbor",
  "ivory",
  "mallow",
  "kelp",
  "lilac",
  "maple",
  "nectar",
  "ochre",
  "peony",
  "quill",
  "rowan",
  "sage",
  "thistle",
  "umber",
  "violet",
  "willow",
  "yarrow",
  "zephyr",
  "birch",
];

interface State {
  ids: string[];
  here: number;
}

/** One upright column whose props the walk can change between renders, never remounting. */
const column = (state: State, onJump: (index: number) => void, onFocusSquare: (index: number) => void) => (
  <ReadSquares
    axis="column"
    squares={Array.from({ length: state.ids.length }, (): SquareKind => "seen")}
    here={state.here}
    label="the thread, oldest first"
    names={state.ids.map((id) => `Letter ${id}`)}
    ids={state.ids}
    onJump={onJump}
    onFocusSquare={onFocusSquare}
  />
);

describe("a thread read by keyboard, as earlier letters arrive", () => {
  it("steps on, a page of older mail arrives, and Enter opens the letter stepped on", () => {
    const onJump = vi.fn();
    const onFocusSquare = vi.fn();
    const state: State = { ids: ["A", "B", "C", "D"], here: 1 };
    const paint = () =>
      column(
        state,
        (index) => {
          state.here = index;
          onJump(index);
        },
        onFocusSquare,
      );
    const { rerender } = render(paint());
    square("Letter B").focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(square("Letter C"));
    expect(onFocusSquare.mock.calls.map(([i]) => i)).toEqual([2]);
    state.ids = ["X", ...state.ids];
    state.here += 1;
    rerender(paint());
    expect(document.activeElement, "the focus stayed on the letter stepped on").toBe(square("Letter C"));
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    expect(
      onJump.mock.calls.map(([i]) => i),
      "one jump, to index 3",
    ).toEqual([3]);
    expect(state.ids[3], "the jump lands on the same letter").toBe("C");
    rerender(paint());
    expect(rings(), "the jump is reflected in here").toEqual(["Letter C"]);
  });

  for (let seed = 1; seed <= 12; seed++) {
    it(`the walk holds as letters arrive, seed ${seed}`, () => {
      const draw = seeded(seed);
      const onJump = vi.fn();
      const onFocusSquare = vi.fn();
      const state: State = { ids: ["A", "B", "C", "D"], here: 1 };
      const paint = () =>
        column(
          state,
          (index) => {
            state.here = index;
            onJump(index);
          },
          onFocusSquare,
        );
      const { rerender } = render(paint());
      let focusId = "B";
      let openedId = "B";
      const jumps: number[] = [];
      const focusLog: number[] = [];
      let arrived = 0;
      square("Letter B").focus();
      expect(stops()).toHaveLength(1, "the walk starts on one tab stop");
      for (let step = 0; step < 24; step++) {
        const note = `seed ${seed}, step ${step}`;
        const action = ACTIONS[draw(ACTIONS.length)];
        const from = state.ids.indexOf(focusId);
        if (action === "prepend") {
          state.ids = [WORDS[arrived++], ...state.ids];
          state.here += 1;
          rerender(paint());
        } else if (action === "enter" || action === "space") {
          fireEvent.keyDown(document.activeElement!, { key: action === "enter" ? "Enter" : " " });
          jumps.push(from);
          openedId = focusId;
          rerender(paint());
        } else {
          const key =
            action === "up"
              ? "ArrowUp"
              : action === "down"
                ? "ArrowDown"
                : action === "home"
                  ? "Home"
                  : "End";
          const to =
            action === "up"
              ? Math.max(from - 1, 0)
              : action === "down"
                ? Math.min(from + 1, state.ids.length - 1)
                : action === "home"
                  ? 0
                  : state.ids.length - 1;
          fireEvent.keyDown(document.activeElement!, { key });
          if (to !== from) {
            focusId = state.ids[to];
            focusLog.push(to);
          }
        }
        expect(stops(), `${note}: one tab stop`).toHaveLength(1);
        expect(stops()[0]?.getAttribute("aria-label"), `${note}: the stop rests on the focused letter`).toBe(
          `Letter ${focusId}`,
        );
        expect(document.activeElement, `${note}: the focus is on the tracked letter`).toBe(
          square(`Letter ${focusId}`),
        );
        expect(rings(), `${note}: the ring is on the last opened letter`).toEqual([`Letter ${openedId}`]);
        expect(
          onJump.mock.calls.map(([i]) => i),
          `${note}: only activations jumped`,
        ).toEqual(jumps);
        expect(
          onFocusSquare.mock.calls.map(([i]) => i),
          `${note}: the moves said where they went`,
        ).toEqual(focusLog);
      }
    });
  }
});
