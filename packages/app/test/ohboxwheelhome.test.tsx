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

describe("scrolling back to the top returns the focus", () => {
  it("the list takes the focus from the hidden way-back button", () => {
    const { scroller } = farFromTop();
    const back = screen.getByRole("button", { name: "Back to top" });
    back.focus();
    expect(document.activeElement).toBe(back);
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    expect(back.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).toBe(scroller);
  });

  it("focus elsewhere stays where it was", () => {
    const { container, scroller } = farFromTop();
    const input = document.createElement("input");
    container.append(input);
    input.focus();
    expect(document.activeElement).toBe(input);
    const back = screen.getByRole("button", { name: "Back to top" });
    scroller.scrollTop = 0;
    fireEvent.scroll(scroller);
    expect(back.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).toBe(input);
  });
});
