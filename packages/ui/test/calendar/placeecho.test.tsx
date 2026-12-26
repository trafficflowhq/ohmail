/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EventForm, type EventFormRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

function placeRow(value: string): EventFormRow {
  return {
    id: "place",
    items: [{ kind: "openText", label: "Place", value, placeholder: "Find", ref: null, onPress: vi.fn() }],
  };
}

describe("place echo on the openText control", () => {
  it("case one: describes the room and follows a rerender", () => {
    const { rerender } = render(<EventForm rows={[placeRow("Hall 7")]} />);
    const button = screen.getByRole("button", { name: "Place" });
    expect(button.getAttribute("aria-description")).toBe("Hall 7");

    rerender(<EventForm rows={[placeRow("Hall 8")]} />);
    const updated = screen.getByRole("button", { name: "Place" });
    expect(updated.getAttribute("aria-description")).toBe("Hall 8");
  });

  it("case two: an empty value leaves name, placeholder and no description", () => {
    render(<EventForm rows={[placeRow("")]} />);
    const button = screen.getByRole("button", { name: "Place" });
    expect(button.textContent).toBe("Find");
    expect(button.getAttribute("aria-description")).toBeNull();
  });
});
