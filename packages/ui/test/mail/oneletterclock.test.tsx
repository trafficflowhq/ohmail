/** @vitest-environment jsdom */
/**
 * A stamp whose name and title read one date and time twice, differing only in the comma before the clock,
 * must not repeat the same words as a description. When the title adds the date, the description stays.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { HeadStamp } from "../../src/mail/Reading/MessageHeadStamp.js";

afterEach(cleanup);

describe("the stamp that reads one date and time twice", () => {
  it("carries no description where the title only repeats the name", () => {
    const { rerender } = render(
      <HeadStamp
        stamp={{ when: "Sat 3 May 2025 11:20", full: false, title: "Sat 3 May 2025, 11:20" }}
        staticMetadata={false}
      />,
    );
    const closed = screen.getByRole("button", { name: "Sat 3 May 2025 11:20" });
    expect(closed.hasAttribute("aria-description")).toBe(false);
    expect(closed.hasAttribute("aria-describedby")).toBe(false);
    expect(closed.getAttribute("data-tip")).toBe("Sat 3 May 2025, 11:20");
    rerender(
      <HeadStamp
        stamp={{ when: "Sat 3 May 2025, 11:20", full: true, title: "Sat 3 May 2025 11:20" }}
        staticMetadata={false}
      />,
    );
    const open = screen.getByRole("button", { name: "Sat 3 May 2025, 11:20" });
    expect(open).toBe(closed);
    expect(open.hasAttribute("aria-description")).toBe(false);
    expect(open.hasAttribute("aria-describedby")).toBe(false);
    expect(open.getAttribute("data-tip")).toBe("Sat 3 May 2025 11:20");
  });

  it("keeps the full description where the title adds the date", () => {
    render(
      <HeadStamp
        stamp={{ when: "11:20", full: false, title: "Sat 3 May 2025, 11:20" }}
        staticMetadata={false}
      />,
    );
    const button = screen.getByRole("button", { name: "11:20" });
    button.removeAttribute("aria-description");
    expect(screen.getByRole("button", { name: "11:20", description: "Sat 3 May 2025, 11:20" })).toBe(button);
  });
});
