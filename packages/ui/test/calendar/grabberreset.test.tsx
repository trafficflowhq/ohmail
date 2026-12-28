/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EventCard } from "@ohmail/ui/calendar";

afterEach(cleanup);

/* jsdom has no pointer events: a bubbling mouse event that carries where the finger is and which one. */
function gesture(name: string, id: number, y: number) {
  const event = new MouseEvent(name, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clientY", { value: y });
  Object.defineProperty(event, "pointerId", { value: id });
  return event;
}

describe("a pull the layout change drops", () => {
  it("a pull left behind when the sheet becomes a card does not bar the next pull", () => {
    const onPress = vi.fn();
    const sheet = (frame: "sheet" | "card") => (
      <EventCard frame={frame} title="Trip" tone={153} close={{ label: "Close", onPress }} />
    );
    const { rerender } = render(sheet("sheet"));
    const dialog = screen.getByRole("dialog", { name: "Trip" });
    const grabber = dialog.firstElementChild!;
    fireEvent(grabber, gesture("pointerdown", 1, 300));
    fireEvent(grabber, gesture("pointermove", 1, 350));
    expect(dialog.style.translate).toBe("0 50px");
    rerender(sheet("card"));
    /* The layout change abandons the gesture: no translation left on the card. */
    expect(dialog.style.translate).toBe("");
    fireEvent(dialog, gesture("pointerup", 1, 350));
    expect(onPress).not.toHaveBeenCalled();
    rerender(sheet("sheet"));
    const sheetAgain = screen.getByRole("dialog", { name: "Trip" });
    const grabberAgain = sheetAgain.firstElementChild!;
    fireEvent(grabberAgain, gesture("pointerdown", 2, 300));
    fireEvent(grabberAgain, gesture("pointermove", 2, 395));
    fireEvent(sheetAgain, gesture("pointerup", 2, 395));
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("a redraw with a fresh close object keeps the pull that is under way", () => {
    const onPress = vi.fn();
    const { rerender } = render(
      <EventCard frame="sheet" title="Trip" tone={153} close={{ label: "Close", onPress }} />,
    );
    const dialog = screen.getByRole("dialog", { name: "Trip" });
    const grabber = dialog.firstElementChild!;
    fireEvent(grabber, gesture("pointerdown", 1, 300));
    fireEvent(grabber, gesture("pointermove", 1, 340));
    rerender(<EventCard frame="sheet" title="Trip" tone={153} close={{ label: "Close", onPress }} />);
    fireEvent(dialog, gesture("pointerup", 1, 380));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(dialog.style.translate).toBe("");
  });
});
