import type { KeyboardEvent } from "react";
import type { CalendarEventFace } from "./faces.js";
import type { EventActions } from "./use-event-actions.js";

export function calendarComposing(native: KeyboardEvent<HTMLElement>["nativeEvent"] | undefined): boolean {
  return native?.isComposing === true || native?.keyCode === 229;
}

/** A repeated key acts once; a key whose default an earlier handler canceled stays untouched. */
export function calendarCommandBlocked(
  repeat: boolean,
  native: Parameters<typeof calendarComposing>[0],
): boolean {
  return repeat || calendarComposing(native) || native?.defaultPrevented === true;
}

export function cardKeys({
  event,
  actions,
  edit,
  duplicate,
  canTransfer,
  removable,
  blocked,
  setMoveMenu,
  deleteEvent,
}: {
  event: CalendarEventFace;
  actions: EventActions;
  edit: { onPress: () => void } | null;
  duplicate?: () => void;
  canTransfer: boolean;
  removable: boolean;
  blocked: boolean;
  setMoveMenu: (anchor: HTMLElement) => void;
  deleteEvent: (anchor: HTMLElement) => void;
}) {
  const canMove = edit || actions.proposal.baseOf(event) !== undefined;
  return (key: KeyboardEvent<HTMLDivElement>) => {
    const target = key.target as HTMLElement;
    if (
      blocked ||
      calendarCommandBlocked(key.repeat, key.nativeEvent) ||
      (key.ctrlKey && !key.altKey) ||
      key.metaKey ||
      target.closest("input, textarea, select, [contenteditable], a[href]")
    )
      return;
    const pressed = key.key;
    if (key.altKey) {
      if (!key.shiftKey || !canMove || event.start.kind !== "date") return;
      const days = pressed === "ArrowLeft" ? -1 : pressed === "ArrowRight" ? 1 : 0;
      if (!days) return;
      actions.start(event, { kind: "resize", edge: key.ctrlKey ? "start" : "end", days }, target);
    } else if (!key.shiftKey && pressed.toLowerCase() === "e" && edit) {
      edit.onPress();
    } else if (!key.shiftKey && pressed.toLowerCase() === "m" && canTransfer) {
      setMoveMenu(target);
    } else if (!key.shiftKey && removable && ["d", "Delete", "Backspace"].includes(pressed)) {
      deleteEvent(target);
    } else if (key.shiftKey && pressed.toLowerCase() === "d" && duplicate) {
      duplicate();
    } else if (key.shiftKey && canMove) {
      const days = pressed === "ArrowLeft" ? -1 : pressed === "ArrowRight" ? 1 : 0;
      const delta = pressed === "ArrowUp" ? -15 : pressed === "ArrowDown" ? 15 : 0;
      const minutes = delta ? (actions.moveTime(event, delta, false)?.minutes ?? 0) : 0;
      if (!days && !minutes) return;
      actions.start(event, { kind: "time", days, minutes }, target);
    } else return;
    key.preventDefault();
    key.stopPropagation();
  };
}
