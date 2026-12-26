/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { SwipeHeading, type RowSwipe } from "../../src/mail/Lists/row-swipe.js";

afterEach(cleanup);

function trayFor(open: boolean, show: () => void, close: () => void, press = vi.fn()): RowSwipe {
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

function Heading({ press }: { press: () => void }) {
  const [open, setOpen] = useState(false);
  return (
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
  );
}

describe("the sender choices opened by keyboard", () => {
  it("the keyboard's click on the label hands the focus to the first choice of the tray", () => {
    const press = vi.fn();
    render(<Heading press={press} />);
    const choose = screen.getByRole("button", { name: "Choose" });
    choose.focus();
    fireEvent.click(choose, { detail: 0 });
    expect(screen.getByRole("button", { name: "News" }), "the tray never opened").toBeTruthy();
    expect(document.activeElement, "the focus fell out of the tray").toBe(
      screen.getByRole("button", { name: "News" }),
    );
    expect(press, "a choice fired").not.toHaveBeenCalled();
  });

  it("a tray that was open before any focus kept the outside focus", () => {
    const { unmount } = render(<button type="button">Outside</button>);
    screen.getByRole("button", { name: "Outside" }).focus();
    const { unmount: unmountHeading } = render(
      <SwipeHeading
        id="b"
        swipe={trayFor(
          true,
          () => undefined,
          () => undefined,
        )}
      >
        <span>Row</span>
      </SwipeHeading>,
    );
    expect(screen.getByRole("button", { name: "News" }), "the open tray never drew").toBeTruthy();
    expect(document.activeElement, "the open tray stole the outside focus").toBe(
      screen.getByRole("button", { name: "Outside" }),
    );
    unmount();
    unmountHeading();
  });
});
