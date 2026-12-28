/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CalendarHead, ViewSwitch } from "@ohmail/ui/calendar";

afterEach(cleanup);

function head(onPress: () => void, onOpen: () => void) {
  render(
    <CalendarHead
      title="March"
      hot={false}
      goTo={{ label: "Date", onPress }}
      views={<ViewSwitch label="View" views={[]} value={null} compact onOpen={onOpen} />}
    />,
  );
}

/** A fresh Enter: an uncancelled keydown brings its own click, as in a browser. */
function freshPress(button: HTMLElement) {
  const allowed = fireEvent.keyDown(button, { key: "Enter" });
  if (allowed) button.click();
}

/** A held Enter arrives with repeat set; only a cancelled one may not press again. */
function heldPress(button: HTMLElement) {
  const allowed = fireEvent.keyDown(button, { key: "Enter", repeat: true });
  if (allowed) button.click();
}

/** As on popup close: the focus leaves and comes back to the control. */
function focusAwayAndBack(button: HTMLElement) {
  fireEvent.blur(button);
  button.blur();
  button.focus();
}

describe("a held Enter after a popup closes", () => {
  it("does not reopen the date door when focus returns", () => {
    const onPress = vi.fn();
    head(onPress, vi.fn());
    const button = screen.getByRole("button", { name: "Date" });
    freshPress(button);
    heldPress(button);
    expect(onPress).toHaveBeenCalledTimes(1);
    focusAwayAndBack(button);
    freshPress(button);
    expect(onPress).toHaveBeenCalledTimes(2);
  });

  it("does not reopen the views menu when focus returns", () => {
    const onOpen = vi.fn();
    head(vi.fn(), onOpen);
    const button = screen.getByRole("button", { name: "View" });
    freshPress(button);
    heldPress(button);
    expect(onOpen).toHaveBeenCalledTimes(1);
    focusAwayAndBack(button);
    freshPress(button);
    expect(onOpen).toHaveBeenCalledTimes(2);
  });
});
