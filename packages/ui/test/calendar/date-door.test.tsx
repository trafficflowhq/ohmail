/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CalendarHead } from "@ohmail/ui/calendar";

afterEach(cleanup);

describe("the date door in the calendar heading", () => {
  it("advertises a dialog and starts closed", () => {
    const onPress = vi.fn();
    render(<CalendarHead title="March" hot={false} goTo={{ label: "Go to date", onPress }} />);
    const button = screen.getByRole("button", { name: "Go to date" });
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("reports the card open and shut as it stands", () => {
    const onPress = vi.fn();
    const open = { label: "Go to date", onPress, open: true };
    const shut = { label: "Go to date", onPress, open: false };
    const { rerender } = render(
      <CalendarHead title="March" hot={false} goTo={{ label: "Go to date", onPress }} />,
    );
    const button = screen.getByRole("button", { name: "Go to date" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    rerender(<CalendarHead title="March" hot={false} goTo={open} />);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    rerender(<CalendarHead title="March" hot={false} goTo={shut} />);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it("leaves the heading plain where there is no date to go to", () => {
    render(<CalendarHead title="Invitations" hot={false} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain("Invitations");
    expect(screen.queryByRole("button", { name: "Go to date" })).toBeNull();
  });
});
