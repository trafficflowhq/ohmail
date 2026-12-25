/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FoundEventRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

/** The words a control describes itself with must name this row's own appointment. */
function describes(button: HTMLElement, title: string, when: string): void {
  const described = button.getAttribute("aria-describedby");
  expect(described).not.toBeNull();
  const words = document.getElementById(described ?? "");
  expect(words).not.toBeNull();
  expect(words?.textContent).toContain(title);
  expect(words?.textContent).toContain(when);
}

describe("an event found in a letter, among others", () => {
  it("gives each row's Add, Dismiss and Show a description naming its own appointment", () => {
    const lunchAdd = vi.fn(),
      lunchDismiss = vi.fn(),
      trainAdd = vi.fn(),
      trainDismiss = vi.fn();
    const { rerender } = render(
      <>
        <FoundEventRow
          when="10:00"
          title="Lunch"
          add={{ label: "Add", onPress: lunchAdd }}
          dismiss={{ label: "Dismiss", onPress: lunchDismiss }}
        />
        <FoundEventRow
          when="10:00"
          title="Train"
          add={{ label: "Add", onPress: trainAdd }}
          dismiss={{ label: "Dismiss", onPress: trainDismiss }}
        />
      </>,
    );
    const adds = screen.getAllByRole("button", { name: "Add" });
    const dismisses = screen.getAllByRole("button", { name: "Dismiss" });
    expect(adds).toHaveLength(2);
    expect(dismisses).toHaveLength(2);
    // The first row is Lunch, the second Train.
    for (const button of adds) {
      describes(button, button === adds[0] ? "Lunch" : "Train", "10:00");
    }
    for (const button of dismisses) {
      const title = button === dismisses[0] ? "Lunch" : "Train";
      describes(button, title, "10:00");
      const other = title === "Lunch" ? "Train" : "Lunch";
      const words = document.getElementById(button.getAttribute("aria-describedby") ?? "");
      expect(words?.textContent).not.toContain(other);
    }

    fireEvent.click(adds[1]);
    expect(trainAdd).toHaveBeenCalledTimes(1);
    expect(lunchAdd).not.toHaveBeenCalled();
    expect(lunchDismiss).not.toHaveBeenCalled();
    expect(trainDismiss).not.toHaveBeenCalled();

    rerender(
      <>
        <FoundEventRow
          when="10:00"
          title="Lunch"
          add={{ label: "Add", onPress: lunchAdd }}
          dismiss={{ label: "Dismiss", onPress: lunchDismiss }}
        />
        <FoundEventRow when="10:00" title="Train" on={{ tone: 243, show: { label: "Show in calendar" } }} />
      </>,
    );
    const show = screen.getByRole("button", { name: "Show in calendar" });
    describes(show, "Train", "10:00");
    const words = document.getElementById(show.getAttribute("aria-describedby") ?? "");
    expect(words?.textContent).not.toContain("Lunch");
  });
});
