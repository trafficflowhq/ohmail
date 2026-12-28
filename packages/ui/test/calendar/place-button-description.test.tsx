/** @vitest-environment jsdom */
/**
 * The place button in the form and the map buttons carry their description even
 * where the aria-description attribute is removed to model an older reader: the
 * words stay reachable through the hidden node the description points at.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EventCard, EventForm, type EventFormRow } from "@ohmail/ui/calendar";

afterEach(cleanup);

function placeRow(value: string, titled: boolean): EventFormRow {
  return {
    id: "place",
    items: [
      { kind: "openText", label: "Place", value, placeholder: "Find", ref: null, onPress: vi.fn() },
      { kind: "link", text: "Maps", title: titled ? "Opens openstreetmap.org" : undefined },
    ],
  };
}

function card() {
  return (
    <EventCard
      title="Meet"
      tone={null}
      close={{ label: "Close" }}
      where={[{ text: "Hall B", maps: { label: "Maps", title: "Opens openstreetmap.org" } }]}
    />
  );
}

function stripDescriptions(): void {
  Array.from(document.querySelectorAll("button")).forEach((button) =>
    button.removeAttribute("aria-description"),
  );
}

describe("the place description a reader hears without aria-description", () => {
  it("describes the room and both map buttons through their hidden words", () => {
    render(
      <>
        <EventForm rows={[placeRow("Hall B", true)]} />
        {card()}
      </>,
    );
    stripDescriptions();
    expect(screen.getByRole("button", { name: "Place", description: "Hall B" })).toBeInstanceOf(
      HTMLButtonElement,
    );
    expect(
      screen.getAllByRole("button", { name: "Maps", description: "Opens openstreetmap.org" }),
    ).toHaveLength(2);
  });

  it("keeps names with no description where the words are empty", () => {
    const { rerender } = render(<EventForm rows={[placeRow("", false)]} />);
    const place = screen.getByRole("button", { name: "Place" });
    const maps = screen.getByRole("button", { name: "Maps" });
    rerender(<EventForm rows={[placeRow("", false)]} />);
    expect(screen.getByRole("button", { name: "Place" })).toBe(place);
    expect(screen.getByRole("button", { name: "Maps" })).toBe(maps);
    expect(place.hasAttribute("aria-describedby")).toBe(false);
    expect(maps.hasAttribute("aria-describedby")).toBe(false);
  });
});
