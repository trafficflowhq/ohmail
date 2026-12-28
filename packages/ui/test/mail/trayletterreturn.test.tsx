/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SwipeHeading, type RowSwipe } from "../../src/mail/Lists/row-swipe.js";

afterEach(cleanup);

function trayFor(open: boolean, press: () => void): RowSwipe {
  return {
    tray: {
      label: "Choose",
      choices: [
        { label: "News", icon: "news", press },
        { label: "More", icon: "more", press },
      ],
      threshold: 120,
      open,
      show() {},
      close() {},
    },
    pulled: 0,
  };
}

function heading(id: string, open: boolean, press: () => void) {
  return (
    <SwipeHeading id={id} swipe={trayFor(open, press)}>
      <span>Row</span>
    </SwipeHeading>
  );
}

describe("closing the sender choices opened by keyboard", () => {
  it("the focus rests when the same slot now holds a different letter", () => {
    const press = vi.fn();
    const { rerender } = render(heading("a", false, press));
    const choose = screen.getByRole("button", { name: "Choose" });
    choose.focus();
    fireEvent.click(choose, { detail: 0 });
    rerender(heading("a", true, press));
    expect(screen.getByRole("button", { name: "News" }), "the tray never opened").toBeTruthy();
    expect(document.activeElement, "the first choice never took the focus").toBe(
      screen.getByRole("button", { name: "News" }),
    );
    rerender(heading("b", false, press));
    expect(document.activeElement, "the focus jumped to the other letter").toBe(document.body);
    expect(press, "a choice fired").not.toHaveBeenCalled();
  });

  it("the trigger takes the focus back when the same letter closes the tray", () => {
    const press = vi.fn();
    const { rerender } = render(heading("a", false, press));
    const choose = screen.getByRole("button", { name: "Choose" });
    choose.focus();
    fireEvent.click(choose, { detail: 0 });
    rerender(heading("a", true, press));
    rerender(heading("a", false, press));
    expect(screen.getByRole("button", { name: "Choose" }), "the trigger never came back").toBeTruthy();
    expect(document.activeElement, "the focus did not return to the trigger").toBe(
      screen.getByRole("button", { name: "Choose" }),
    );
    expect(press, "a choice fired").not.toHaveBeenCalled();
  });
});
