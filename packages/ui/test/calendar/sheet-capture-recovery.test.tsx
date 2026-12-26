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

describe("losing capture ends the pull", () => {
  it("clears the pull on a matching loss and lets a fresh pull close", () => {
    const onPress = vi.fn();
    const { sheet, grabber } = sheetFixture(onPress);
    pull("pointerdown", grabber, 300, 1);
    pull("pointermove", sheet, 340, 1);
    pull("lostpointercapture", sheet, 340, 1);
    expect(sheet.style.translate).toBe("");
    expect(onPress).not.toHaveBeenCalled();
    /* Without an up for 1, a fresh pull by 2 still closes. */
    pull("pointerdown", grabber, 300, 2);
    pull("pointermove", sheet, 390, 2);
    pull("pointerup", sheet, 390, 2);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it("keeps a fresh pull when the loss names another finger", () => {
    const onPress = vi.fn();
    const { sheet, grabber } = sheetFixture(onPress);
    pull("pointerdown", grabber, 300, 1);
    pull("pointermove", sheet, 390, 1);
    pull("lostpointercapture", sheet, 390, 2);
    pull("pointerup", sheet, 390, 1);
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
