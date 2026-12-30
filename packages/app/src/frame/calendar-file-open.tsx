import { Button, Dialog } from "@ohmail/ui/base";
import { useCallback, useEffect, useId, useState } from "react";
import {
  clockOf,
  ICS_PARSE_MAX_CHARS,
  parseIcsEvents,
  type CalendarConnectionRecord,
  type CalendarPort,
  type CalendarRecord,
  type IcsEventPreview,
} from "@ohmail/app-logic/calendar";
import { viewOnlyOf } from "@ohmail/app-logic/calendar";
import { calendarFileDay, calendarFileEndDay, calendarFileSeed } from "./calendar-file.js";
import type { FrameCommands, FrameHost } from "./contract.js";
import type { FrameInner } from "./commands.js";
import type { ReportSlotApi } from "./report-slot.js";
import { useText } from "../text/index.js";
import { NONE } from "../host/contract.js";

function hasWritableCalendar(store: FrameHost["engine"]["store"]): boolean {
  const connections = store
    .entries<CalendarConnectionRecord | null>("calendar_connection")
    .flatMap(({ entity }) => (entity ? [entity] : []));
  return store
    .entries<CalendarRecord | null>("calendar")
    .flatMap(({ entity }) => (entity ? [entity] : []))
    .some(
      (calendar) =>
        calendar.shown &&
        !viewOnlyOf(
          calendar,
          connections.find((connection) => connection.id === calendar.connectionId),
        ),
    );
}

export function useCalendarFileOpen(
  host: FrameHost,
  calendarPort: CalendarPort | typeof NONE,
  commands: FrameCommands,
  seed: FrameInner["calendarDraftSeed"],
  slot: ReportSlotApi,
  calendarText: ReturnType<typeof useText>,
): {
  readonly events: readonly IcsEventPreview[] | null;
  readonly cancel: () => void;
  readonly choose: (event: IcsEventPreview) => void;
} {
  const engine = host.engine;
  const [events, setEvents] = useState<readonly IcsEventPreview[] | null>(null);
  const openEvent = useCallback(
    (event: IcsEventPreview) => {
      seed.current = calendarFileSeed(event);
      const day = calendarFileDay(event.start);
      commands.go(
        { place: "day", sub: day, words: { panel: "new", draftDay: day } },
        { history: "open-dialog" },
      );
    },
    [commands, seed],
  );
  const open = useCallback(
    (text: string) => {
      // Clear the earlier choices first, so a file that cannot open cannot leave them behind.
      setEvents(null);
      if (text.length > ICS_PARSE_MAX_CHARS) {
        slot.report(calendarText("file.tooLarge"));
        return;
      }
      const parsed = parseIcsEvents(text);
      if (parsed.length === 0) {
        slot.report(calendarText("file.invalid"));
        return;
      }
      if (calendarPort === NONE || !hasWritableCalendar(engine.store)) {
        slot.report(calendarText("file.connect"), {
          action: calendarText("connect"),
          onAction: () => commands.go({ place: "calsettings", sub: "calaccounts" }),
        });
        return;
      }
      // A cancelled one is shown before it is taken over, also when it is alone.
      if (parsed.length > 1 || parsed[0]!.cancelled) setEvents(parsed);
      else openEvent(parsed[0]!);
    },
    [calendarPort, calendarText, commands, engine, openEvent, slot],
  );
  useEffect(() => {
    const held = globalThis as { __ohmailCalendarFile?: unknown };
    // One take for both arrivals: the held value is cleared when it is the one being taken,
    // so a later rerender (a new language makes a new open) cannot open it a second time.
    const take = (text: unknown) => {
      if (typeof text !== "string") return;
      if (held.__ohmailCalendarFile === text) delete held.__ohmailCalendarFile;
      open(text);
    };
    const listener = (event: Event) => take((event as CustomEvent<unknown>).detail);
    globalThis.addEventListener("ohmail:calendar-file", listener);
    take(held.__ohmailCalendarFile);
    return () => globalThis.removeEventListener("ohmail:calendar-file", listener);
  }, [open]);
  const choose = useCallback(
    (event: IcsEventPreview) => {
      setEvents(null);
      openEvent(event);
    },
    [openEvent],
  );
  return {
    events,
    cancel: () => setEvents(null),
    choose,
  };
}

/** The wall clock and zone of one timed end, for the chooser's hidden description. Null for an all-day end. */
function clockDescriptionOf(time: IcsEventPreview["start"]): string | null {
  if (time.allDay) return null;
  const zone = time.tzid ?? (time.utc ? "UTC" : null);
  const clock = clockOf(time.wall.hour * 60 + time.wall.minute);
  return zone === null ? clock : `${clock} ${zone}`;
}

/** The clock range of a timed event; a missing or all-day end leaves the start alone. An all-day event only shows a range when it runs past its first day. */
function rangeDescriptionOf(event: IcsEventPreview): string | null {
  const start = clockDescriptionOf(event.start);
  if (start === null) {
    const firstDay = calendarFileDay(event.start);
    const last = calendarFileEndDay(event);
    return last !== null && last > firstDay ? `${firstDay} – ${last}` : null;
  }
  const end = event.end;
  if (!end || end.allDay) return start;
  const endClock = clockDescriptionOf(end);
  if (endClock === null) return start;
  const dayHere = calendarFileDay(event.start);
  const dayPrefix = calendarFileDay(end) === dayHere ? "" : `${calendarFileDay(end)} `;
  return `${start} – ${dayPrefix}${endClock}`;
}

export function CalendarFileChooser({
  events,
  choose,
  cancel,
}: {
  events: readonly IcsEventPreview[];
  choose: (event: IcsEventPreview) => void;
  cancel: () => void;
}) {
  const t = useText("calendar");
  const clockId = useId();
  return (
    <Dialog
      open
      onClose={cancel}
      title={t("file.chooseTitle")}
      line={t("file.chooseBody")}
      product="cal"
      list
      cancel={{ label: t("closeEvent") }}
    >
      {events.map((event, index) => {
        const locationHere = event.location?.trim() || "";
        const summaryHere = event.summary?.trim() ?? "";
        const organizerHere = event.organizer?.email ?? null;
        const description = [
          event.cancelled ? t("edit.cancelled") : null,
          rangeDescriptionOf(event),
          locationHere,
          organizerHere !== null && organizerHere !== locationHere && organizerHere !== summaryHere
            ? organizerHere
            : null,
        ]
          .filter(Boolean)
          .join(" · ");
        const clockIdHere = `${clockId}-clock-${index}`;
        return (
          <div key={`${event.uid ?? "event"}-${index}`} role="listitem">
            {description === "" ? null : (
              <span hidden id={clockIdHere}>
                {description}
              </span>
            )}
            <Button
              kind="two"
              wrap
              describedBy={description === "" ? undefined : clockIdHere}
              onPress={() => choose(event)}
            >
              {`${event.summary || t("file.untitled")} · ${calendarFileDay(event.start)}`}
            </Button>
          </div>
        );
      })}
    </Dialog>
  );
}
