/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CalendarMenu, useCalendarMenu } from "../../src/calendar/event-menu-trigger.js";
import type { EventClipboard } from "../../src/calendar/use-event-clipboard.js";

const menuKey = `F${10}`;
const open = vi.fn();
const chipKey = vi.fn();
const parentKey = vi.fn();
const clipboard = { chipKey } as unknown as EventClipboard;

function Chip() {
  const { eventProps } = useCalendarMenu();
  return (
    <div onKeyDown={parentKey}>
      <button {...(eventProps<HTMLButtonElement>({ id: "e", state: "plain" }) ?? {})}>chip</button>
    </div>
  );
}

function renderChip() {
  return render(
    <CalendarMenu.Provider value={{ open, slot: null, clipboard }}>
      <Chip />
    </CalendarMenu.Provider>,
  );
}

afterEach(() => {
  cleanup();
  open.mockClear();
  chipKey.mockClear();
  parentKey.mockClear();
});

it("a held menu key reopens nothing and never reaches the surface", () => {
  const { container } = renderChip();
  const chip = container.querySelector("button") as HTMLElement;
  expect(fireEvent.keyDown(chip, { key: "ContextMenu", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(chip, { key: menuKey, shiftKey: true, repeat: true })).toBe(false);
  expect(open).not.toHaveBeenCalled();
  expect(parentKey).not.toHaveBeenCalled();
});

it("a fresh menu key opens at the chip itself", () => {
  const { container } = renderChip();
  const chip = container.querySelector("button") as HTMLElement;
  expect(fireEvent.keyDown(chip, { key: menuKey, shiftKey: true })).toBe(false);
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "event", id: "e", at: chip, opener: chip }),
  );
});
