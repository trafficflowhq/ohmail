/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { EventCard } from "@ohmail/ui/calendar";

afterEach(cleanup);

function renderCard(onPress: ReturnType<typeof vi.fn>, onKeyDown: ReturnType<typeof vi.fn>) {
  render(
    <div onKeyDown={onKeyDown}>
      <EventCard title="Review" tone={null} when="14:30" close={{ label: "Close", onPress }} />
    </div>,
  );
  screen.getByRole("button", { name: "Close" }).focus();
}

describe("the open card and a repeating Escape", () => {
  it("a repeating Escape leaves the meeting open and stops at the card", () => {
    const onPress = vi.fn();
    const onKeyDown = vi.fn();
    renderCard(onPress, onKeyDown);
    const held = fireEvent.keyDown(screen.getByRole("button", { name: "Close" }), {
      key: "Escape",
      repeat: true,
      cancelable: true,
    });
    expect(held).toBe(false);
    expect(onPress).not.toHaveBeenCalled();
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
  });

  it("a fresh cancelable Escape closes once only, with no parent keydown", () => {
    const onPress = vi.fn();
    const onKeyDown = vi.fn();
    renderCard(onPress, onKeyDown);
    const held = fireEvent.keyDown(screen.getByRole("button", { name: "Close" }), {
      key: "Escape",
      cancelable: true,
    });
    expect(held).toBe(false);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onKeyDown).not.toHaveBeenCalled();
  });
});
