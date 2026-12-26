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

describe("the sheet pull belongs to one finger", () => {
  it("stays open when a second finger moves and lifts on the sheet", () => {
    const onPress = vi.fn();
    const { sheet, grabber } = sheetFixture(onPress);
    pull("pointerdown", grabber, 300, 1);
    pull("pointermove", sheet, 400, 2);
    pull("pointerup", sheet, 400, 2);
    pull("pointerup", grabber, 300, 1);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("keeps the first pull when a second finger takes the grabber and its cancel loses the pull", () => {
    const onPress = vi.fn();
    const { sheet, grabber } = sheetFixture(onPress);
    pull("pointerdown", grabber, 300, 1);
    pull("pointerdown", grabber, 450, 2);
    pull("pointercancel", sheet, 450, 2);
    pull("pointermove", sheet, 390, 1);
    pull("pointerup", sheet, 390, 1);
    expect(onPress).toHaveBeenCalledTimes(1);
    /* A fresh pull of only forty pixels stays open too. */
    pull("pointerdown", grabber, 300, 1);
    pull("pointermove", grabber, 340, 1);
    pull("pointerup", grabber, 340, 1);
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
