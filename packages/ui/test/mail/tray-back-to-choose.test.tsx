/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { SwipeHeading, type RowSwipe } from "../../src/mail/Lists/row-swipe.js";

afterEach(cleanup);

function trayFor(open: boolean, show: () => void, close: () => void, press: () => void): RowSwipe {
  return {
    tray: {
      label: "Choose",
      choices: [
        { label: "News", icon: "news", press },
        { label: "More", icon: "more", press },
      ],
      threshold: 120,
      open,
      show,
      close,
    },
    pulled: 0,
  };
}

function Host({ press }: { press: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SwipeHeading
        id="a"
        swipe={trayFor(
          open,
          () => setOpen(true),
          () => setOpen(false),
          press,
        )}
      >
        <span>Row</span>
      </SwipeHeading>
      <button type="button" data-testid="outside">
        Outside
      </button>
      <button type="button" onClick={() => setOpen(false)}>
        Back
      </button>
    </>
  );
}

describe("closing the sender choices opened by keyboard", () => {
  it("the trigger that opened the tray takes the focus back when the tray closes", () => {
    const press = vi.fn();
    render(<Host press={press} />);
    const choose = screen.getByRole("button", { name: "Choose" });
    choose.focus();
    fireEvent.click(choose, { detail: 0 });
    expect(screen.getByRole("button", { name: "News" }), "the tray never opened").toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Choose" }), "the trigger never came back").toBeTruthy();
    expect(document.activeElement, "the focus did not return to the trigger").toBe(
      screen.getByRole("button", { name: "Choose" }),
    );
    expect(press, "a choice fired").not.toHaveBeenCalled();
  });

  it("a focus given outside after opening stays outside", () => {
    const press = vi.fn();
    render(<Host press={press} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose" }), { detail: 0 });
    screen.getByTestId("outside").focus();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(document.activeElement, "the focus was stolen from outside").toBe(screen.getByTestId("outside"));
    expect(press, "a choice fired").not.toHaveBeenCalled();
  });
});
