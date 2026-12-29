/** @vitest-environment jsdom */
import type { MutableRefObject } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { Sheet } from "@ohmail/ui/mail";
import { useKeyboardStays } from "../../src/reader/column-keyboard.js";

const noop = () => {};

function Column({ keyboard }: { keyboard: MutableRefObject<boolean> }) {
  const [ref] = useKeyboardStays(noop, keyboard);
  return (
    <div ref={ref}>
      <Sheet
        kind="reading"
        foot={
          <div className="rd-toolbar">
            <button>Later</button>
          </div>
        }
        jump={<button>Latest</button>}
      >
        <button>Sender</button>
      </Sheet>
    </div>
  );
}

/** Focus one control of the column, then swap the column under a new key. */
function swapFrom(name: "Later" | "Latest" | "Sender"): void {
  const keyboard: MutableRefObject<boolean> = { current: false };
  const tree = (which: string) => <Column key={which} keyboard={keyboard} />;
  const view = render(tree("first"));
  screen.getByRole("button", { name }).focus();
  view.rerender(tree("second"));
  expect(document.activeElement).toBe(document.querySelector("[data-reading-scroll]"));
}

afterEach(cleanup);

it("hands the keyboard to the next letter's scroller after the toolbar's Later had it", () => {
  swapFrom("Later");
});

it("hands the keyboard to the next letter's scroller after the Latest jump had it", () => {
  swapFrom("Latest");
});

it("hands the keyboard to the next letter's scroller after Sender had it", () => {
  swapFrom("Sender");
});

it("leaves the keyboard on a button beside the column", () => {
  const keyboard: MutableRefObject<boolean> = { current: false };
  const tree = (which: string) => (
    <>
      <button>List</button>
      <Column key={which} keyboard={keyboard} />
    </>
  );
  const view = render(tree("first"));
  const list = screen.getByRole("button", { name: "List" });
  list.focus();
  view.rerender(tree("second"));
  expect(document.activeElement).toBe(list);
});
