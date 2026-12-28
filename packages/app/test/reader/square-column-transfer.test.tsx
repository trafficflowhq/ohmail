/** @vitest-environment jsdom */
import type { MutableRefObject } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ReadSquares, Sheet } from "@ohmail/ui/mail";
import { useKeyboardStays } from "../../src/reader/column-keyboard.js";

const noop = () => {};

function Column({
  keyboard,
  axis,
  withSquares,
}: {
  keyboard: MutableRefObject<boolean>;
  axis: "head" | "column";
  withSquares?: boolean;
}) {
  const [ref] = useKeyboardStays(noop, keyboard);
  const run = (
    <ReadSquares
      label="Letters"
      squares={["seen", "seen"]}
      here={1}
      names={["First", "Second"]}
      onJump={noop}
      axis={axis}
    />
  );
  const squares = withSquares ? run : undefined;
  return (
    <div ref={ref}>
      <Sheet
        kind="reading"
        top={axis === "head" ? squares : undefined}
        gutter={axis === "column" ? squares : undefined}
      >
        <p>Letter</p>
      </Sheet>
    </div>
  );
}

/** Focus Second in the column's own squares, then swap the column under a new key. */
function swapWithSquares(axis: "head" | "column"): HTMLElement | null {
  const keyboard: MutableRefObject<boolean> = { current: false };
  const tree = (which: string) => <Column key={which} keyboard={keyboard} axis={axis} withSquares />;
  const view = render(tree("first"));
  screen.getByRole("button", { name: "Second" }).focus();
  view.rerender(tree("second"));
  return document.activeElement as HTMLElement | null;
}

afterEach(cleanup);

it("hands the keyboard to the next letter's scroller after the head squares had it", () => {
  expect(swapWithSquares("head")).toBe(document.querySelector("[data-reading-scroll]"));
});

it("hands the keyboard to the next letter's scroller after the gutter squares had it", () => {
  expect(swapWithSquares("column")).toBe(document.querySelector("[data-reading-scroll]"));
});

it("leaves the keyboard on squares kept outside the column", () => {
  const keyboard: MutableRefObject<boolean> = { current: false };
  const squares = (
    <ReadSquares
      label="Letters"
      squares={["seen", "seen"]}
      here={1}
      names={["First", "Second"]}
      onJump={noop}
      axis="row"
    />
  );
  const tree = (which: string) => (
    <>
      <Column key={which} keyboard={keyboard} axis="head" />
      {/* the squares stand beside the column, not inside it */}
      {squares}
    </>
  );
  const view = render(tree("first"));
  const second = screen.getByRole("button", { name: "Second" });
  second.focus();
  view.rerender(tree("second"));
  expect(document.activeElement).toBe(second);
});
