import { Fragment, useRef, useState, useId } from "react";
import type { CalendarEventRecord, CalendarRecord } from "@ohmail/app-logic/calendar";
import { Button, Icon, useReplacementFocus } from "@ohmail/ui/base";
import type { EventCardRow } from "@ohmail/ui/calendar";
import { NONE, type HostContract } from "../host/index.js";
import { useLocale, useText, type Text } from "../text/index.js";
import { useCalendarOwnAddresses } from "./own-addresses.js";
import { letterLabel } from "./letter-label.js";
import { eventDetails } from "./event-card-details.js";
import type { CalendarEventFace } from "./faces.js";
import type { useEventLetters } from "./use-event-letters.js";

export function useEventCardRows(
  event: CalendarEventFace,
  host: HostContract,
  t: Text,
  letters: ReturnType<typeof useEventLetters>["links"],
): EventCardRow[] {
  const locale = useLocale();
  const own = useCalendarOwnAddresses();
  const rows = rowsOf(event, host, t, locale, own);
  if (letters.length) {
    rows.push({
      label: t("letters", { count: letters.length }),
      children: <EventLetterHistory key={event.id} links={letters} />,
    });
  }
  return rows;
}

type Links = ReturnType<typeof useEventLetters>["links"];

function EventLetterHistory({ links }: { links: Links }) {
  const t = useText("calendar");
  const [expanded, setExpanded] = useState(false);
  const idBase = useId();
  const remaining = links.length - 2;
  const root = useRef<HTMLDivElement | null>(null);
  const { onFocus, onBlur } = useReplacementFocus(root, "button:not(:disabled)");
  const renderLetter = (letter: Links[number], index: number) => {
    const descId = `${idBase}-${index}`;
    return (
      <Fragment key={`letter-${letter.id}`}>
        <Button
          kind="quiet"
          size="s"
          onPress={letter.open}
          describedBy={links.length > 1 ? descId : undefined}
        >
          {letterLabel(letter.subject, t)}
        </Button>
        {links.length > 1 && (
          <span id={descId} hidden>
            {t("shown", { shown: index + 1, total: links.length })}
          </span>
        )}
      </Fragment>
    );
  };
  // One flat list of siblings: a letter keeps its place and its focus when the list grows.
  const siblings = (expanded ? links : links.slice(0, 2)).map((letter, index) => renderLetter(letter, index));
  if (remaining > 0) {
    siblings.splice(
      2,
      0,
      <Button key="toggle" kind="quiet" size="s" expanded={expanded} onPress={() => setExpanded(!expanded)}>
        {t(expanded ? "lettersLess" : "lettersMore", { count: remaining })}
      </Button>,
    );
  }
  return (
    <div ref={root} className="cal-event-letter-history" onFocus={onFocus} onBlur={onBlur}>
      {siblings}
    </div>
  );
}

function rowsOf(
  event: CalendarEventFace,
  host: HostContract,
  t: Text,
  locale: string,
  own: readonly string[] | null,
): EventCardRow[] {
  const port = host.wires.calendar;
  const stored = port === NONE ? undefined : port.events().find(({ record }) => record.id === event.recordId);
  const calendar =
    stored &&
    host.engine.store
      .entries<CalendarRecord | null>("calendar")
      .find(({ entity }) => entity?.id === stored.record.calendarId)?.entity;
  const rows: EventCardRow[] = [];
  if (calendar) {
    rows.push({
      label: t("create.calendar"),
      tone: event.tone,
      text: calendar.name,
      children: event.viewOnly ? <Icon name="lock" size={16} className="oh-ecard-lock" /> : null,
    });
  }
  if (event.viewOnlyReason) {
    rows.push({ label: t("edit.access"), note: t(`edit.readOnlyReason.${event.viewOnlyReason}`) });
  } else if (event.signInNeeded) {
    rows.push({ label: t("edit.access"), note: t("edit.readOnlyReason.connection") });
  }
  if (calendar?.access === "busy" || !stored) return rows;
  const confirmed = host.engine.store.get<CalendarEventRecord>("calendar_event", stored.record.id);
  rows.push(...eventDetails(stored.record, confirmed, own, t, locale, event.start));
  return rows;
}
