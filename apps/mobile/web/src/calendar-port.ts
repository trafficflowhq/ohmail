import type { OhmailEngine } from "./engine-package";
import { calendarPortOf, type CalendarPort } from "@ohmail/app-logic/calendar";

export function phoneCalendarPort(engine: OhmailEngine, transport: NonNullable<ReturnType<OhmailEngine["calendarTransport"]>>, setup: CalendarPort["setup"]) {
  return calendarPortOf({
    engine, transport, online: typeof window === "undefined" ? undefined : window, clock: { uuid: () => crypto.randomUUID(), now: Date.now },
    mayRun: () => engine.calendarQueueReady(), settings: transport.calendarSettings,
    setSuggestionDismissed: transport.setSuggestionDismissed, setup,
    ready: (enabledAt) => engine.calendarReady(enabledAt),
    held: () => engine.calendarHeld(), load: (span) => engine.loadCalendar(span),
  });
}
