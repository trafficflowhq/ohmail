/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { useOverlayFocus } from "../../src/base/Overlays/overlay-focus.js";

afterEach(cleanup);

/** The reading column's outer div: where the menu's keys would return, and the scroller inside it. */
function world(focusableColumn: boolean): { wrapper: HTMLDivElement; scroller: HTMLDivElement } {
  const wrapper = document.createElement("div");
  const scroller = document.createElement("div");
  scroller.tabIndex = -1;
  if (focusableColumn) wrapper.tabIndex = -1;
  wrapper.append(scroller);
  document.body.append(wrapper);
  scroller.focus();
  return { wrapper, scroller };
}

function Panel({ back }: { back: HTMLElement | null }) {
  const box = useRef<HTMLDivElement>(null);
  useOverlayFocus(
    true,
    box,
    (el) => el.querySelector("button"),
    () => back,
  );
  return (
    <div ref={box}>
      <button type="button">inside</button>
    </div>
  );
}

describe("the keys go home after a menu over the reading column closes", () => {
  it("a wrapper that takes no keys hands them to the scroller it holds", () => {
    const { wrapper, scroller } = world(false);
    expect(document.activeElement).toBe(scroller);
    const panel = render(<Panel back={wrapper} />);
    expect(document.activeElement?.textContent).toBe("inside");
    panel.unmount();
    expect(document.activeElement).toBe(scroller);
    wrapper.remove();
  });

  it("a column that itself takes the keys keeps them", () => {
    const { wrapper, scroller } = world(true);
    expect(document.activeElement).toBe(scroller);
    const panel = render(<Panel back={wrapper} />);
    expect(document.activeElement?.textContent).toBe("inside");
    panel.unmount();
    expect(document.activeElement).toBe(wrapper);
    wrapper.remove();
  });
});
