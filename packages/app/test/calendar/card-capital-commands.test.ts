/** @vitest-environment jsdom */
import type { KeyboardEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import { cardKeys } from "../../src/calendar/event-card-keys.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { EventActions } from "../../src/calendar/use-event-actions.js";

/**
 * Caps Lock (or Shift) typed E and M open the same controls as the lowercase keys: the comparison must
 * ignore the case of the letter, while Shift+E itself stays an untouched keystroke.
 */
function makeKeys(overrides: { readonly key: string; readonly shiftKey?: boolean }) {
  const actions = {
    proposal: { baseOf: () => undefined },
    start: vi.fn(),
    moveTime: vi.fn(() => undefined),
  } as unknown as EventActions;
  const edit = { onPress: vi.fn() };
  const setMoveMenu = vi.fn();
  const deleteEvent = vi.fn();
  const target = document.createElement("button");
  const handler = cardKeys({
    event: {} as CalendarEventFace,
    actions,
    edit,
    canTransfer: true,
    removable: false,
    blocked: false,
    setMoveMenu,
    deleteEvent,
  });
  const event = {
    key: overrides.key,
    target,
    repeat: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: overrides.shiftKey ?? false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    nativeEvent: { isComposing: false, keyCode: 0 },
  } as unknown as KeyboardEvent<HTMLDivElement>;
  handler(event);
  return { edit, setMoveMenu, deleteEvent, target, event };
}

describe("card keys with caps lock on", () => {
  it("a capital unshifted E opens the edit once and consumes the event once", () => {
    const { edit, setMoveMenu, event } = makeKeys({ key: "E" });
    expect(edit.onPress).toHaveBeenCalledTimes(1);
    expect(setMoveMenu).toHaveBeenCalledTimes(0);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("a capital unshifted M opens the move menu on the button once and consumes the event once", () => {
    const { edit, setMoveMenu, target, event } = makeKeys({ key: "M" });
    expect(setMoveMenu).toHaveBeenCalledTimes(1);
    expect(setMoveMenu).toHaveBeenCalledWith(target);
    expect(edit.onPress).toHaveBeenCalledTimes(0);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("shift E stays untouched: no action and no event consumption", () => {
    const { edit, setMoveMenu, deleteEvent, event } = makeKeys({ key: "E", shiftKey: true });
    expect(edit.onPress).toHaveBeenCalledTimes(0);
    expect(setMoveMenu).toHaveBeenCalledTimes(0);
    expect(deleteEvent).toHaveBeenCalledTimes(0);
    expect(event.preventDefault).toHaveBeenCalledTimes(0);
    expect(event.stopPropagation).toHaveBeenCalledTimes(0);
  });
});
