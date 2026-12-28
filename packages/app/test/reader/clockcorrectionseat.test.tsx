/** @vitest-environment jsdom */
/**
 * A dated resurface choice with a typed time that is no time books nothing: it keeps the menu open, and the focus comes
 * back to the time field so the person can put the time right there. A plain move away from the field (a Tab) is left
 * alone. Now books as usual, since it ignores the time.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readerZone } from "@ohmail/app-logic/reader";
import { ResurfaceMenu } from "../../src/reader/actions/ResurfaceMenu.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import readerEn from "../../messages/reader.en.json" with { type: "json" };
import sharedEn from "../../messages/shared.en.json" with { type: "json" };

const EN: Messages = { ...readerEn, ...sharedEn };

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  vi.useFakeTimers({ toFake: ["Date"] });
  // A Tuesday morning, so the horizons name real days; only the date moves.
  vi.setSystemTime(new Date(2026, 9, 13, 8, 59));
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const timeField = () => screen.getByLabelText("Time") as HTMLInputElement;

function openMenu() {
  const act = vi.fn();
  const onClose = vi.fn();
  render(
    <TextProvider locale="en" messages={EN} timeZone={readerZone()}>
      <ResurfaceMenu phone={false} open onClose={onClose} anchor={{ current: document.body }} act={act} />
    </TextProvider>,
  );
  return { act, onClose };
}

describe("the resurface time left unread", () => {
  it("brings focus back to the time when a dated choice cannot be booked", () => {
    const { act, onClose } = openMenu();
    const time = timeField();
    time.focus();
    fireEvent.change(time, { target: { value: "25:99" } });
    const nextWeek = screen.getByRole("menuitem", { name: "Next week" });
    nextWeek.focus();
    // A plain move away works: the blur did not pull focus back on its own.
    expect(document.activeElement).toBe(nextWeek);
    fireEvent.click(nextWeek);
    expect(document.activeElement).toBe(timeField());
    expect(timeField().value).toBe("25:99");
    expect(timeField().getAttribute("aria-invalid")).toBe("true");
    expect(act).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("still books Now while the time is unread", () => {
    const { act, onClose } = openMenu();
    const time = timeField();
    time.focus();
    fireEvent.change(time, { target: { value: "25:99" } });
    fireEvent.click(screen.getByRole("menuitem", { name: "Now" }));
    expect(act).toHaveBeenCalledWith(null);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
