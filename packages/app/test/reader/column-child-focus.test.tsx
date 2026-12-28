/** @vitest-environment jsdom */
import type { MutableRefObject } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useKeyboardStays } from "../../src/reader/column-keyboard.js";

const noop = () => {};

function Column({ keyboard }: { keyboard: MutableRefObject<boolean> }) {
  const [ref] = useKeyboardStays(noop, keyboard);
  return (
    <div ref={ref}>
      <div className="oh-sheet-scroll" tabIndex={-1}>
        <button type="button">Sender</button>
        <a href="#">Meet</a>
      </div>
    </div>
  );
}

/** Draw a keyed column, then rerender it under another key with a focus chosen between the swaps. */
function swapColumn(focus: "sender" | "meet"): HTMLElement | null {
  const keyboard: MutableRefObject<boolean> = { current: false };
  const tree = (which: string) => (
    <>
      <Column key={which} keyboard={keyboard} />
      <button type="button">List</button>
    </>
  );
  const view = render(tree("first"));
  const pick =
    focus === "sender"
      ? screen.getByRole("button", { name: "Sender" })
      : screen.getByRole("link", { name: "Meet" });
  pick.focus();
  view.rerender(tree("second"));
  return document.activeElement as HTMLElement | null;
}

afterEach(cleanup);

it("hands the keyboard to the next letter's scroller after the sender had it", () => {
  expect(swapColumn("sender")).toBe(document.querySelector(".oh-sheet-scroll"));
});

it("hands the keyboard to the next letter's scroller after the link had it", () => {
  expect(swapColumn("meet")).toBe(document.querySelector(".oh-sheet-scroll"));
});

it("leaves the keyboard where it stood outside the column", () => {
  const keyboard: MutableRefObject<boolean> = { current: false };
  const tree = (which: string) => (
    <>
      <Column key={which} keyboard={keyboard} />
      <button type="button">List</button>
    </>
  );
  const view = render(tree("first"));
  const list = screen.getByRole("button", { name: "List" });
  list.focus();
  view.rerender(tree("second"));
  expect(document.activeElement).toBe(list);
});
