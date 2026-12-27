/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EventCard } from "@ohmail/ui/calendar";

afterEach(cleanup);

/* jsdom has no pointer events: mouse events named like pointer ones, each with a finger number on it. */
function pull(type: string, target: Element, y: number, finger: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y });
  Object.defineProperty(event, "pointerId", { value: finger });
  fireEvent(target, event);
}

function sheetFixture(onPress: () => void) {
  render(
    <EventCard
      frame="sheet"
      title="Poster review"
      tone={153}
      when="14:30–15:30"
      close={{ label: "Close", onPress }}
    />,
  );
  const sheet = screen.getByRole("dialog", { name: "Poster review" });
  return { sheet, grabber: sheet.firstElementChild! };
}

describe("the closing follows the release position", () => {
  it("stays open when the last move went past the line but the release came back", () => {
    const onPress = vi.fn();
    const { sheet, grabber } = sheetFixture(onPress);
    pull("pointerdown", grabber, 300, 1);
    pull("pointermove", sheet, 390, 1);
    pull("pointerup", sheet, 370, 1);
    expect(onPress).not.toHaveBeenCalled();
    expect(sheet.style.getPropertyValue("translate")).toBe("");
  });

  it("closes when the release reaches the line after a shorter move", () => {
    cleanup();
    const onPress = vi.fn();
    const { sheet, grabber } = sheetFixture(onPress);
    pull("pointerdown", grabber, 300, 1);
    pull("pointermove", sheet, 370, 1);
    pull("pointerup", sheet, 380, 1);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(sheet.style.getPropertyValue("translate")).toBe("");
  });

  it("closes when the finger lifts past the line it had moved past", () => {
    const onPress = vi.fn();
    const { sheet, grabber } = sheetFixture(onPress);
    pull("pointerdown", grabber, 300, 1);
    pull("pointermove", sheet, 390, 1);
    pull("pointerup", sheet, 390, 1);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(sheet.style.getPropertyValue("translate")).toBe("");
  });
});
