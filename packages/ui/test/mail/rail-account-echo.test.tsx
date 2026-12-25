/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RailFoot, type RailFootProps } from "../../src/mail/index.js";

afterEach(cleanup);

/* The account button of a calendar rail: it repeats the count in note and title, so the description must go. */
const account = (
  over: Partial<NonNullable<RailFootProps["account"]>> = {},
): NonNullable<RailFootProps["account"]> => ({
  name: "Ada",
  address: "A",
  note: "Loading",
  title: "Loading",
  ...over,
});

const button = () => document.querySelector("button.oh-railfoot-account")!;

describe("RailFoot account button", () => {
  it("drops the description while the title only repeats the note, and keeps the hint", () => {
    const { rerender } = render(<RailFoot account={account()} />);
    expect(button().getAttribute("aria-label")).toBe("Ada · Loading · A");
    expect(button().hasAttribute("aria-description")).toBe(false);
    expect(button().getAttribute("data-tip")).toBe("Loading");

    const ready = { note: "3 calendars", title: "3 calendars" };
    rerender(<RailFoot account={account({ loading: false, ...ready })} />);
    expect(button().getAttribute("aria-label")).toBe("Ada · 3 calendars · A");
    expect(button().hasAttribute("aria-description")).toBe(false);
    expect(button().getAttribute("data-tip")).toBe("3 calendars");
  });

  it("keeps the description when the title says more than the note", () => {
    const { rerender } = render(
      <RailFoot account={account({ loading: false, note: "3 calendars", title: "Account settings" })} />,
    );
    expect(button().getAttribute("aria-label")).toBe("Ada · 3 calendars · A");
    expect(button().getAttribute("aria-description")).toBe("Account settings");
    expect(button().getAttribute("data-tip")).toBe("Account settings");

    rerender(<RailFoot account={account({ loading: false, note: "3 calendars", title: "3 calendars" })} />);
    expect(button().hasAttribute("aria-description")).toBe(false);
  });
});
