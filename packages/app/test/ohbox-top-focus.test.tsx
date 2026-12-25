/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { at, msg, ohbox } from "./ohbox/ohbox-world.js";
import { wideWindow } from "./ohbox/setup.js";

beforeEach(wideWindow);
afterEach(cleanup);

function farFromTop() {
  const { view } = ohbox({ newForYou: ["a", "b", "c"].map((id, i) => msg({ id, date: at(10 - i) })) });
  const scroller = view.container.querySelector<HTMLElement>("[data-window-top]")!.parentElement!;
  Object.defineProperty(scroller, "clientHeight", { value: 400, configurable: true });
  scroller.scrollTop = 300;
  fireEvent.scroll(scroller);
  return { container: view.container, scroller };
}

describe("after the jump to the top, the keyboard returns to the ohbox", () => {
  it("a keyboard jump hands the focus to the list, not to the gone button", () => {
    const { scroller } = farFromTop();
    const back = screen.getByRole("button", { name: "Back to top" });
    back.focus();
    fireEvent.click(back, { detail: 0 });
    fireEvent.scroll(scroller);
    expect(scroller.scrollTop).toBe(0);
    expect(document.activeElement).toBe(scroller);
    expect(screen.queryByRole("button", { name: "Back to top" })).toBeNull();
  });

  it("a pointer click returns the list and leaves the focus where it stood", () => {
    const { container, scroller } = farFromTop();
    const input = document.createElement("input");
    container.append(input);
    input.focus();
    expect(document.activeElement).toBe(input);
    fireEvent.click(screen.getByRole("button", { name: "Back to top" }), { detail: 1 });
    expect(scroller.scrollTop).toBe(0);
    expect(document.activeElement).toBe(input);
    expect(scroller.tabIndex).toBe(-1);
  });
});
