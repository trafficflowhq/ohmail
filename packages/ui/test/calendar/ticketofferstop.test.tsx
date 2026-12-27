/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { FoundEventRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

const addPress = vi.fn();
const dismissPress = vi.fn();

describe("a found appointment losing its add action", () => {
  it("keeps the place on Dismiss when the calendar stops accepting and only Dismiss stands", () => {
    const { rerender } = render(
      <FoundEventRow
        when="10:00"
        title="Train"
        add={{ label: "Add", onPress: addPress }}
        dismiss={{ label: "Dismiss", onPress: dismissPress }}
      />,
    );
    const add = screen.getByRole("button", { name: "Add" });
    add.focus();
    expect(document.activeElement).toBe(add);

    rerender(
      <FoundEventRow when="10:00" title="Train" dismiss={{ label: "Dismiss", onPress: dismissPress }} />,
    );
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    expect(document.activeElement).toBe(dismiss);
    expect(addPress).not.toHaveBeenCalled();
    expect(dismissPress).not.toHaveBeenCalled();
  });

  it("lets a standing Dismiss keep focus when Add is taken away", () => {
    const { rerender } = render(
      <FoundEventRow
        when="10:00"
        title="Train"
        add={{ label: "Add", onPress: addPress }}
        dismiss={{ label: "Dismiss", onPress: dismissPress }}
      />,
    );
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    dismiss.focus();
    expect(document.activeElement).toBe(dismiss);

    rerender(
      <FoundEventRow when="10:00" title="Train" dismiss={{ label: "Dismiss", onPress: dismissPress }} />,
    );
    expect(document.activeElement).toBe(dismiss);
    expect(addPress).not.toHaveBeenCalled();
    expect(dismissPress).not.toHaveBeenCalled();
  });
});
