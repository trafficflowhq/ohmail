import { HeldRow } from "../calendar/HeldRow.js";
import { CalendarList } from "../calendar/patterns.js";
import { usePendingEvents } from "../calendar/CalendarFirstStep.js";
import { useMemo } from "react";
import { GroupHeading } from "@ohmail/ui/mail";
import {
  agendaDays,
  clockTime,
  dayShort,
  rowTime,
  yearOf,
  type RangeActs,
  type RangeInput,
} from "@ohmail/app-logic/calendar";
import type { CalendarEventDrag } from "../calendar/view.js";
import { useLocale, useText } from "../text/index.js";

/** The phone's picked day: its rows under the month. */
export function PickedDay({
  input,
  acts,
  onDrag,
}: {
  input: RangeInput;
  acts: RangeActs;
  onDrag?: CalendarEventDrag;
}) {
  const pending = usePendingEvents();
  const t = useText("month");
  const calendar = useText("calendar");
  const locale = useLocale();
  const day = useMemo(
    () =>
      agendaDays({
        from: input.anchor,
        days: 1,
        today: input.today,
        zone: input.zone,
        zones: input.zones,
        items: input.events,
        keyOf: (event) => event.id,
        keepFirst: true,
      }).days[0],
    [input.anchor, input.today, input.zone, input.zones, input.events],
  );
  const rows = day?.rows ?? [];
  const hot = input.anchor === input.today;
  const heading = hot ? t("today") : dayShort(input.anchor, locale, yearOf(input.today));
  return (
    <section className="cal-mo-day" aria-label={heading}>
      <GroupHeading count={rows.length ? String(rows.length) : undefined} hot={hot}>
        {heading}
      </GroupHeading>
      {rows.length ? (
        <div role="list">
          {rows.map((r) => {
            const { time, now } = rowTime({ ...r, day: input.anchor }, input.today, input.nowMinute);
            const words =
              time.kind === "allDay"
                ? t("allDay")
                : time.kind === "until"
                  ? t("until", { time: clockTime(time.minute, locale) })
                  : time.kind === "untilDay"
                    ? t("untilDay", { day: dayShort(time.day, locale, yearOf(input.today)) })
                    : time.to === null
                      ? clockTime(time.from, locale)
                      : t("span", { from: clockTime(time.from, locale), to: clockTime(time.to, locale) });
            const trip =
              onDrag !== undefined &&
              !r.allDay &&
              (!r.first || r.lastDay > input.anchor) &&
              !r.item.viewOnly &&
              "timeEditable" in r.item &&
              r.item.timeEditable === true;
            // The waiting dot is silent to a screen reader; a letter's word stands on the second line already.
            const suffix =
              "letter" in r.item && r.item.letter
                ? undefined
                : r.item.state === "off"
                  ? calendar("edit.cancelled")
                  : r.item.waits
                    ? calendar("toAnswer")
                    : undefined;
            const parts = [r.item.title, words, r.item.second, ...r.item.people, suffix, r.item.status?.text];
            const label =
              suffix === undefined && r.item.status?.text === undefined
                ? undefined
                : parts.filter(Boolean).join(" · ");
            return (
              <div key={r.key} role="listitem">
                <HeldRow
                  eventId={r.item.id}
                  day={input.anchor}
                  mark={{ kind: "calendar", tone: r.item.tone }}
                  title={r.item.title}
                  label={label}
                  recordId={r.item.ref.event}
                  saveMark={r.item.status?.mark}
                  saving={!!r.item.status && !r.item.status.confirmed && !r.item.status.failed}
                  time={words}
                  second={[r.item.second, ...r.item.people].filter(Boolean).join(" · ") || undefined}
                  now={now}
                  off={r.item.state === "off"}
                  quiet={r.item.state === "maybe"}
                  waits={r.item.waits}
                  open={r.key === input.open}
                  dayEdges={
                    trip
                      ? { start: calendar("actions.resizeStart"), end: calendar("actions.resizeEnd") }
                      : undefined
                  }
                  onPointerDown={trip ? (event) => onDrag?.(r.item.id, event, input.anchor) : undefined}
                  onOpen={() => acts.event(r.item)}
                />
              </div>
            );
          })}
        </div>
      ) : (
        <CalendarList
          label={t("nothing")}
          legacy={<p className="cal-mo-none">{pending ?? t("nothing")}</p>}
        />
      )}
    </section>
  );
}
