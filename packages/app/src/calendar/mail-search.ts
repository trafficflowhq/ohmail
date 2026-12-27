import { useEffect, useMemo } from "react";
import { isoOfDay, nowIn, readerZones } from "@ohmail/app-logic/calendar";
import { scheduleFirstDerivation } from "@ohmail/app-logic/session/first-paint";
import { useSharedCalendarSettings } from "../calsettings/settings-read.js";
import { findCalendarEvents } from "../calsearch/find.js";
import { useFrame } from "../frame/commands.js";
import { NONE } from "../host/index.js";
import type { SearchBeside } from "../search/beside.js";
import { useTimeZone } from "../text/index.js";
import { asLetterSays } from "./later-letters.js";
import { calendarSearchSpan, useFacesLater, useNow, useSources } from "./where.js";

/** The field is drawn and has the caret before the calendar is read. */
const AFTER_OPENING_MS = 300;

/** Mail Search reads the same local occurrences as Calendar Search. */
export function useCalendarMatches(): SearchBeside["events"] {
  const { host, commands } = useFrame();
  const enabled = typeof useSharedCalendarSettings()?.said?.enabledAt === "string";
  const port = enabled ? host.wires.calendar : NONE;
  const zone = useTimeZone();
  const zones = readerZones();
  const now = nowIn(useNow(port !== NONE), zone, zones);
  const today = now === null ? null : isoOfDay(now.day);
  const sources = useSources(port);
  const span =
    port === NONE || today === null ? null : calendarSearchSpan(today, port.held().window.daysBack);
  const faces = useFacesLater(port, sources, span, today, zone, zones);
  const reads = span !== null;
  // Opening Search works no event out: the calendar is read a moment later, while nobody types, or by the first word.
  useEffect(() => {
    if (!reads) return;
    let stop = (): void => undefined;
    const timer = setTimeout(() => (stop = scheduleFirstDerivation(() => void faces())), AFTER_OPENING_MS);
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [reads, faces]);

  return useMemo(() => {
    if (!reads || today === null) return NONE;
    let previous: { text: string; count: number } | undefined;
    return (text: string) => {
      if (text.trim() === "") return null;
      // The same words answer again from the saved count; new words scan once and are saved, even a zero.
      if (previous === undefined || previous.text !== text) {
        const found = faces();
        // Count the events as the calendar's views draw them, so the count is what opening shows.
        previous = {
          text,
          count:
            found === null
              ? 0
              : findCalendarEvents(text, found.events.map(asLetterSays), today, zone, zones).hits.length,
        };
      }
      const count = previous.count;
      return count === 0
        ? null
        : {
            count,
            open: () => commands.go({ place: "calsearch", words: { q: text } }),
          };
    };
  }, [commands, faces, reads, today, zone, zones]);
}
