/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AccountRow } from "../../src/mail/index.js";

afterEach(() => {
  cleanup();
});

describe("AccountRow hears its state on focus", () => {
  it("carries its state as the button's description, and not in its name", () => {
    render(<AccountRow name="Work" address="Work" facts={["IMAP"]} state="Overdue" expanded={false} />);
    expect(screen.getByRole("button", { name: /Work.*IMAP/, description: "Overdue" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Overdue/ })).toBeNull();
  });

  it("drops the description when the account has no state", () => {
    const { rerender } = render(
      <AccountRow name="Work" address="Work" facts={["IMAP"]} state="Overdue" expanded={false} />,
    );
    expect(screen.getByRole("button", { name: /Work.*IMAP/ }).hasAttribute("aria-describedby")).toBe(true);
    rerender(<AccountRow name="Work" address="Work" facts={["IMAP"]} expanded={false} />);
    const button = screen.getByRole("button", { name: /Work.*IMAP/ });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.hasAttribute("aria-describedby")).toBe(false);
  });
});
