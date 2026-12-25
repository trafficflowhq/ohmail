import type { KeyboardEvent } from "react";
import { endTimeEdit, clockValue, parseTimeInput, TIME_PICKER_STEP } from "./time-picker-options.js";
import { moveDraftStart, draftTimes, type EventDraft } from "./event-draft.js";
import type { MenuAnchor } from "./when-rows.js";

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
  const timeKey = (field: "from" | "to", event: KeyboardEvent<HTMLInputElement>) => {
    // While the input method builds a candidate, its keys belong to it alone.
    if (event.nativeEvent?.isComposing) return;
    const active = menu?.kind === "time" && menu.field === field;
    if (active && event.key === "Tab") setMenu(null);
    if (event.key === "Escape" && active) {
      event.preventDefault();
      event.stopPropagation();
      setMenu(null);
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") {
      if (event.key === "Enter" && active) {
        const parsed = parseTimeInput(field === "from" ? draft.from : draft.to);
        if (parsed !== null) {
          event.preventDefault();
          event.stopPropagation();
          if (field === "from") changeStart(clockValue(parsed), true);
          else change(endTimeEdit(draft, clockValue(parsed)));
          setMenu(null);
        }
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const current = parseTimeInput(field === "from" ? draft.from : draft.to) ?? 0;
    const step = event.key === "ArrowDown" ? TIME_PICKER_STEP : -TIME_PICKER_STEP;
    let next = (current + step + 1440) % 1440;
    // An endDay equal to the start day carries no extra day, like a missing one.
    if (
      field === "to" &&
      next === parseTimeInput(draft.from) &&
      (!draft.endDay || draft.endDay === draft.day)
    )
      next = (next + step + 1440) % 1440;
    if (field === "from") changeStart(clockValue(next), true);
    else change(endTimeEdit(draft, clockValue(next)));
    if (!active) setMenu({ kind: "time", field, anchor: event.currentTarget });
  };
  return { changeStart, openTime, timeKey };
}
