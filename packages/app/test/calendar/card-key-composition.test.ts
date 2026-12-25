/** @vitest-environment jsdom */
import type { KeyboardEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import { cardKeys } from "../../src/calendar/event-card-keys.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { EventActions } from "../../src/calendar/use-event-actions.js";

/**
 * A composing keystroke is not a command: while the input method is still composing (isComposing, or the old
 * keyCode 229 the browser sends), the card must do nothing — no edit, no swallowed event.
 */
function makeKeys(overrides: {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly repeat?: boolean;
  readonly target?: HTMLElement;
}) {
  const actions = {
    proposal: { baseOf: () => undefined },
    start: vi.fn(),
    moveTime: vi.fn(() => undefined),
  } as unknown as EventActions;
  const edit = { onPress: vi.fn() };
  const setMoveMenu = vi.fn();
  const deleteEvent = vi.fn();
  const target = overrides.target ?? document.createElement("button");
  const handler = cardKeys({
    event: {} as CalendarEventFace,
    actions,
    edit,
    canTransfer: false,
    removable: false,
    blocked: false,
    setMoveMenu,
    deleteEvent,
  });
  const event = {
    key: "e",
    target,
    repeat: overrides.repeat ?? false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    nativeEvent: {
      isComposing: overrides.isComposing ?? false,
      keyCode: overrides.keyCode ?? 0,
    },
  } as unknown as KeyboardEvent<HTMLDivElement>;
  handler(event);
  return { edit, setMoveMenu, deleteEvent, event };
}

describe("card keys ignore composing", () => {
  it("a composing e (isComposing) does nothing at all", () => {
    const { edit, setMoveMenu, deleteEvent, event } = makeKeys({ isComposing: true });
    expect(edit.onPress).toHaveBeenCalledTimes(0);
    expect(setMoveMenu).toHaveBeenCalledTimes(0);
    expect(deleteEvent).toHaveBeenCalledTimes(0);
    expect(event.preventDefault).toHaveBeenCalledTimes(0);
    expect(event.stopPropagation).toHaveBeenCalledTimes(0);
  });

  it("a composing e (keyCode 229) does nothing at all", () => {
    const { edit, setMoveMenu, deleteEvent, event } = makeKeys({ keyCode: 229 });
    expect(edit.onPress).toHaveBeenCalledTimes(0);
    expect(setMoveMenu).toHaveBeenCalledTimes(0);
    expect(deleteEvent).toHaveBeenCalledTimes(0);
    expect(event.preventDefault).toHaveBeenCalledTimes(0);
    expect(event.stopPropagation).toHaveBeenCalledTimes(0);
  });

  it("a fresh plain e invokes the edit once and stops the event once", () => {
    const { edit, event } = makeKeys({});
    expect(edit.onPress).toHaveBeenCalledTimes(1);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
  });

  it("a repeated e stays ignored", () => {
    const { edit, event } = makeKeys({ repeat: true });
    expect(edit.onPress).toHaveBeenCalledTimes(0);
    expect(event.preventDefault).toHaveBeenCalledTimes(0);
  });

  it("an e typed in a text input stays ignored", () => {
    const input = document.createElement("input");
    const { edit, event } = makeKeys({ target: input });
    expect(edit.onPress).toHaveBeenCalledTimes(0);
    expect(event.preventDefault).toHaveBeenCalledTimes(0);
  });
});
