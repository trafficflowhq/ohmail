/** @vitest-environment jsdom */
import type { KeyboardEvent } from "react";
import { describe, expect, it, vi } from "vitest";
import { cardKeys } from "../../src/calendar/event-card-keys.js";
import type { CalendarEventFace } from "../../src/calendar/faces.js";
import type { EventActions } from "../../src/calendar/use-event-actions.js";

/**
 * A key another handler inside the meeting already claimed (its default was canceled on the native
 * event) must not move the event or open a control here: the card keeps its hands off such keys.
 */
function makeKeys(overrides: {
  readonly key: string;
  readonly shiftKey?: boolean;
  readonly claimed?: boolean;
}) {
  const face = {} as CalendarEventFace;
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
    event: face,
    actions,
    edit,
    canTransfer: true,
    removable: false,
    blocked: false,
    setMoveMenu,
    deleteEvent,
  });
  const claimed = overrides.claimed ?? false;
  const native = new KeyboardEvent("keydown", {
    key: overrides.key,
    shiftKey: overrides.shiftKey ?? false,
    cancelable: true,
  });
  if (claimed) native.preventDefault();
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
    defaultPrevented: native.defaultPrevented,
    nativeEvent: native,
  } as unknown as KeyboardEvent<HTMLDivElement>;
  handler(event);
  return { face, edit, setMoveMenu, deleteEvent, actions, target, event };
}

describe("a key already claimed inside a meeting", () => {
  it("a canceled shift arrow starts no move and touches nothing", () => {
    const { actions, edit, setMoveMenu, event } = makeKeys({
      key: "ArrowLeft",
      shiftKey: true,
      claimed: true,
    });
    expect(actions.start).toHaveBeenCalledTimes(0);
    expect(edit.onPress).toHaveBeenCalledTimes(0);
    expect(setMoveMenu).toHaveBeenCalledTimes(0);
    expect(event.preventDefault).toHaveBeenCalledTimes(0);
    expect(event.stopPropagation).toHaveBeenCalledTimes(0);
  });

  it("a canceled e opens no edit", () => {
    const { actions, edit, setMoveMenu, event } = makeKeys({ key: "e", claimed: true });
    expect(actions.start).toHaveBeenCalledTimes(0);
    expect(edit.onPress).toHaveBeenCalledTimes(0);
    expect(setMoveMenu).toHaveBeenCalledTimes(0);
    expect(event.stopPropagation).toHaveBeenCalledTimes(0);
  });

  it("a canceled m opens no move menu", () => {
    const { actions, edit, setMoveMenu, deleteEvent, event } = makeKeys({ key: "m", claimed: true });
    expect(actions.start).toHaveBeenCalledTimes(0);
    expect(edit.onPress).toHaveBeenCalledTimes(0);
    expect(setMoveMenu).toHaveBeenCalledTimes(0);
    expect(deleteEvent).toHaveBeenCalledTimes(0);
    expect(event.stopPropagation).toHaveBeenCalledTimes(0);
  });

  it("a fresh unclaimed shift arrow still starts one move on the button and consumes the key", () => {
    const { face, actions, target, event } = makeKeys({ key: "ArrowLeft", shiftKey: true });
    expect(actions.start).toHaveBeenCalledTimes(1);
    expect(actions.start).toHaveBeenCalledWith(face, { kind: "time", days: -1, minutes: 0 }, target);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    expect(event.stopPropagation).toHaveBeenCalledTimes(1);
  });
});
