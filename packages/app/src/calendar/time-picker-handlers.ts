import type { KeyboardEvent } from "react";
import { endTimeEdit, clockValue, parseTimeInput, TIME_PICKER_STEP } from "./time-picker-options.js";
import { moveDraftStart, draftTimes, type EventDraft } from "./event-draft.js";
import type { MenuAnchor } from "./when-rows.js";
import { calendarComposing } from "./event-card-keys.js";

interface TimeKeys {
  /** The text in the field. */
  readonly value: string;
  /** Whether the list of times stands open under it. */
  readonly active: boolean;
  readonly show: (anchor: HTMLElement) => void;
  readonly close: () => void;
  readonly commit: (clock: string) => void;
  /** A time the arrows step over. */
  readonly skips?: (minutes: number) => boolean;
}

/**
 * The keys of a field a time is typed in: the arrows step it, Enter takes it from the list, Escape puts the list away.
 * A text that is no time has no next one: the arrows leave it as it stands.
 */
export function timeKeys(
  event: KeyboardEvent<HTMLInputElement>,
  { value, active, show, close, commit, skips }: TimeKeys,
): void {
  // While the input method builds a candidate, its keys belong to it alone; a chord belongs to what holds the field.
  if (calendarComposing(event.nativeEvent) || event.ctrlKey || event.metaKey || event.altKey) return;
  if (active && event.key === "Tab") close();
  const step = event.key === "ArrowDown" ? TIME_PICKER_STEP : event.key === "ArrowUp" ? -TIME_PICKER_STEP : 0;
  // Shift plus an arrow selects text; the clock keeps its hands off it.
  if (step && event.shiftKey) return;
  const typed = parseTimeInput(value);
  if (!step && !(active && (event.key === "Escape" || (event.key === "Enter" && typed !== null)))) return;
  event.preventDefault();
  event.stopPropagation();
  if (!step) {
    if (event.key === "Enter" && typed !== null) commit(clockValue(typed));
    close();
    return;
  }
  if (typed === null) return;
  let next = (typed + step + 1440) % 1440;
  if (skips?.(next)) next = (next + step + 1440) % 1440;
  commit(clockValue(next));
  if (!active) show(event.currentTarget);
}

type Change = (edit: Partial<EventDraft>) => void;

type SetMenu = (menu: MenuAnchor | null) => void;

export function timePickerHandlers(
  draft: EventDraft,
  zone: string,
  menu: MenuAnchor | null,
  setMenu: SetMenu,
  change: Change,
) {
  const duration = draftTimes(draft, zone).minutes;
  const changeStart = (from: string, keepDuration = menu?.kind === "time" && menu.field === "from") =>
    change(
      moveDraftStart(
        keepDuration ? { ...draft, moveLength: draft.moveLength ?? duration } : draft,
        draft.day,
        from,
        zone,
      ),
    );
  const openTime = (field: "from" | "to", anchor: HTMLElement) => setMenu({ kind: "time", field, anchor });
  const timeKey = (field: "from" | "to", event: KeyboardEvent<HTMLInputElement>) =>
    timeKeys(event, {
      value: field === "from" ? draft.from : draft.to,
      active: menu?.kind === "time" && menu.field === field,
      show: (anchor) => openTime(field, anchor),
      close: () => setMenu(null),
      commit: (clock) => (field === "from" ? changeStart(clock, true) : change(endTimeEdit(draft, clock))),
      // An endDay equal to the start day carries no extra day, like a missing one.
      skips: (minutes) =>
        field === "to" &&
        minutes === parseTimeInput(draft.from) &&
        (!draft.endDay || draft.endDay === draft.day),
    });
  return { changeStart, openTime, timeKey };
}
