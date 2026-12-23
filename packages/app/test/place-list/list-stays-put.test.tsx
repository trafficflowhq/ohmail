/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useCursorRowInView } from "../../src/place-list/ListColumn.js";

afterEach(cleanup);

function List({ cursor }: { cursor: string | null }) {
  const scroller = useRef<HTMLDivElement>(null);
  useCursorRowInView(cursor, scroller);
  return (
    <div ref={scroller}>
      {["a", "b"].map((id) => (
        <div key={id} className="oh-row" data-id={id} />
      ))}
    </div>
  );
}

it("scrolls to a row the cursor goes to, and not again when the same row is only named once more", () => {
  const scrolled = vi.fn();
  Element.prototype.scrollIntoView = scrolled;
  const { rerender } = render(<List cursor="a" />);
  rerender(<List cursor={null} />);
  rerender(<List cursor="a" />);
  expect(scrolled).toHaveBeenCalledTimes(1);
  rerender(<List cursor="b" />);
  expect(scrolled).toHaveBeenCalledTimes(2);
});
