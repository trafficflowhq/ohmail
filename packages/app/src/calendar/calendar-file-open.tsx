import { useCallback, useEffect, useState } from "react";
import {
  ICS_PARSE_MAX_CHARS,
  parseIcsEvents,
  type CalendarConnectionRecord,
  type CalendarPort,
  type CalendarRecord,
  type IcsEventPreview,
} from "@ohmail/app-logic/calendar";
import { viewOnlyOf } from "@ohmail/app-logic/calendar";
import { calendarFileDay, calendarFileSeed } from "./calendar-file.js";
import type { FrameCommands, FrameHost } from "../frame/contract.js";
import type { FrameInner } from "../frame/commands.js";
import type { ReportSlotApi } from "../frame/report-slot.js";
import { useText } from "../text/index.js";
import { NONE } from "../host/contract.js";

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
      if (text.length > ICS_PARSE_MAX_CHARS) {
        slot.report(calendarText("file.tooLarge"));
        return;
      }
      const parsed = parseIcsEvents(text);
      if (parsed.length === 0) {
        slot.report(calendarText("file.invalid"));
        return;
      }
      const connections = host.engine.store
        .entries<CalendarConnectionRecord | null>("calendar_connection")
        .flatMap(({ entity }) => (entity ? [entity] : []));
      const writable = host.engine.store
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
      if (calendarPort === NONE || !writable) {
        slot.report(calendarText("file.connect"), {
          action: calendarText("connect"),
          onAction: () => commands.go({ place: "calsettings", sub: "calaccounts" }),
        });
        return;
      }
      if (parsed.length > 1) setEvents(parsed);
      else openEvent(parsed[0]!);
    },
    [calendarPort, calendarText, commands, host.engine.store, openEvent, slot],
  );
  useEffect(() => {
    const listener = (event: Event) => {
      const text = (event as CustomEvent<unknown>).detail;
      if (typeof text === "string") open(text);
    };
    globalThis.addEventListener("ohmail:calendar-file", listener);
    const held = (globalThis as { __ohmailCalendarFile?: unknown }).__ohmailCalendarFile;
    if (typeof held === "string") {
      delete (globalThis as { __ohmailCalendarFile?: unknown }).__ohmailCalendarFile;
      open(held);
    }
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
  return (
    <dialog open className="cal-file-chooser" aria-label={t("file.chooseTitle")}>
      <h2>{t("file.chooseTitle")}</h2>
      <p>{t("file.chooseBody")}</p>
      <ul>
        {events.map((event, index) => (
          <li key={`${event.uid ?? "event"}-${index}`}>
            <button type="button" onClick={() => choose(event)}>
              {event.summary || t("file.untitled")} · {calendarFileDay(event.start)}
            </button>
          </li>
        ))}
      </ul>
      <button type="button" onClick={cancel}>
        {t("closeEvent")}
      </button>
    </dialog>
  );
}
