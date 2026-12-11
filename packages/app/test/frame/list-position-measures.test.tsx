/** @vitest-environment jsdom */
/**
 * A LIST WITH NO PLACE TO RETURN TO MEASURES NOTHING. The list's place is restored once, from the place kept when the
 * list was left. A list with none kept, or one already restored, asks the page for no size when it is drawn again: a
 * size asked while a drawing is being committed makes the browser lay out the page before it paints, on every step
 * of the cursor.
 */
import { cleanup, render } from "@testing-library/react";
import { useRef, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useListPosition } from "../../src/frame/list-position.js";

afterEach(cleanup);

function List({ step, measured }: { readonly step: number; readonly measured: () => void }): ReactNode {
  const scroller = useRef<HTMLElement | null>(null);
  useListPosition({
    name: "ohbox",
    scroller,
    rowSelector: ".oh-row[data-id]",
    footerSelector: ".oh-listtail",
    ready: true,
    seek: () => false,
  });
  return (
    <section
      ref={(node) => {
        scroller.current = node;
        if (node === null) return;
        Object.defineProperty(node, "clientHeight", {
          configurable: true,
          get: () => {
            measured();
            return 600;
          },
        });
      }}
    >
      <div className="oh-row" data-id={`r${step}`} />
    </section>
  );
}

describe("the list's place", () => {
  it("is not measured while the list is drawn again with no place kept", () => {
    let sizes = 0;
    const measured = () => {
      sizes += 1;
    };
    const { rerender } = render(<List step={0} measured={measured} />);
    for (let step = 1; step <= 5; step++) rerender(<List step={step} measured={measured} />);
    expect(sizes).toBe(0);
  });
});
