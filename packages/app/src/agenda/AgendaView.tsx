/**
 * THE AGENDA: days as groups from its first day on, whole days first, then by the hour. Beside a view it
 * is a panel whose first day is today while the span on screen holds today, else the span's first day;
 * on a phone it is a place of its own, the month small over the list. It lists the days it is handed a count
 * of, and asks for more at its foot as it is scrolled: the body works out the occurrences of exactly those days.
 * Where the list reaches past what this device holds, it says so.
 */
import { miniDay } from "../calendar/MonthPicker.js";
import { ZoneNotice } from "../calendar/ZoneNotice.js";
import { usePendingEvents } from "../calendar/CalendarFirstStep.js";
import { CalendarList } from "../calendar/patterns.js";
import { useRowStop, useCalendarHold, useRowDescription } from "../calendar/row-stop.js";
import { useMemo, useRef, useState, type RefObject, type UIEvent } from "react";
import { useKeyBindings } from "@ohmail/app-logic/keys";
import { Button } from "@ohmail/ui/base";
import { GroupHeading, ListHead } from "@ohmail/ui/mail";
import { useCalendarMenu } from "../calendar/event-menu-trigger.js";
import { AgendaRow, MiniMonth, SidePanel } from "@ohmail/ui/calendar";
import {
  addDays,
  agendaDays,
  clockTime,
  dayLong,
  dayShort,
  monthName,
  monthOfDay,
  firstOfMonth,
  shiftMonth,
  weekStartOf,
  monthWeeks,
  rowTime,
  weekdayNames,
  yearOf,
  type AgendaRowData,
  type HeldEdge,
  type RangeActs,
  type RangeInput,
  type ViewEvent,
} from "@ohmail/app-logic/calendar";
import { AnswerLaterGroup } from "./AnswerLaterGroup.js";
import { useCalendarSwipe } from "../calendar/use-calendar-swipe.js";
import { useAgendaScroll } from "./use-agenda-scroll.js";
import { HeldNotice } from "../calendar/HeldNotice.js";
import { useLocale, useText } from "../text/index.js";
import { miniDayActivity } from "./mini-day-activity.js";
import { foldedWords } from "./folded-words.js";
import "./agenda.css";

export { miniDayActivity };
export interface AgendaViewProps {
  readonly input: RangeInput;
  readonly acts: RangeActs;
  readonly edge: HeldEdge;
  /** The list's first day; left out, the picked day. */
  readonly from?: string;
  /** How many days from its first one the list holds: what the body worked the occurrences out over. */
  readonly days: number;
  /** The phone app marks event days in the mini month above the list. */
  readonly miniMonthDots?: boolean;
  /** Asks for more days at the list's foot. */
  readonly onMore: () => void;
  readonly onClose?: () => void;
  readonly onRow?: (id: string, day: string) => void;
  readonly keysHere?: boolean;
}

/** Days the list holds at first, and how many more join at its foot. */
export const AGENDA_DAYS = 60;
export const AGENDA_MORE = 56;
const keyOf = (e: ViewEvent): string => e.id;

export function AgendaView({
  input,
  acts,
  edge,
  from,
  days,
  miniMonthDots,
  onMore,
  onClose,
  onRow,
  keysHere,
}: AgendaViewProps) {
  const pending = usePendingEvents();
  const t = useText("agenda");
  const locale = useLocale();
  const first = from ?? input.anchor;
  const scroller = useRef<HTMLDivElement>(null);
  const openRow = useRef<HTMLDivElement>(null);
  const [folded, setFolded] = useState(false);
  const swipe = useCalendarSwipe(
    (n) =>
      acts.pick(
        folded ? addDays(input.anchor, n * 7) : firstOfMonth(shiftMonth(monthOfDay(input.anchor), n)),
      ),
    setFolded,
  );
  const swipeList = useCalendarSwipe(
    input.device === "phone" ? (n) => acts.pick(addDays(input.anchor, n)) : undefined,
  );

  const { days: groups, unplaced } = useMemo(
    () =>
      agendaDays({
        from: first,
        days,
        today: input.today,
        zone: input.zone,
        zones: input.zones,
        items: input.events,
        keyOf,
        keepFirst: from === undefined,
      }),
    [first, days, input.today, input.zone, input.zones, input.events, from],
  );
  const items = groups.flatMap((g) => g.rows);
  // The open trip stays open from the first day the list holds it, even when it began before.
  const openIndex = items.findIndex((r) => r.item.id === input.open);
  const listing = useRowStop(items.length, openIndex);
  const opened = openIndex < 0 ? undefined : items[openIndex];
  const hasOpenRow = openIndex >= 0;
  useAgendaScroll(first, hasOpenRow, openRow, scroller, input.open, from);
  const onScroll = (e: UIEvent<HTMLDivElement>) => {
    if (nearEndOfList(e.currentTarget)) onMore();
  };
  const content = (
    <>
      {keysHere ? <AgendaTop scroller={scroller} /> : null}
      <HeldNotice
        edge={edge}
        first={first}
        last={addDays(first, days - 1)}
        today={input.today}
        className="cal-ag-note"
      />
      {onClose ? null : <ZoneNotice events={items.map((row) => row.item)} pending={unplaced} />}
      {listing && pending && !items.length ? (
        <CalendarList />
      ) : (
        agendaGroups({ listing, opened, pending, groups, input, acts, onRow, openRow, t, locale })
      )}
    </>
  );
  if (onClose)
    return (
      <SidePanel
        label={t("landmark")}
        head={
          <ListHead
            heading="h2"
            title={t("landmark")}
            hot={first === input.today}
            aside={<Button kind="quiet" size="s" icon="x" label={t("close")} onPress={onClose} />}
          />
        }
        arrives="slide"
        scrollRef={scroller}
        onScroll={onScroll}
      >
        {content}
      </SidePanel>
    );
  const list = (
    <div className="cal-ag-list" ref={scroller} onScroll={onScroll} data-scroll="calagenda" {...swipeList}>
      {content}
    </div>
  );
  if (input.device !== "phone") return <div className="cal-ag">{list}</div>;
  return (
    <div className="cal-ag" data-device="phone">
      <div className="cal-ag-pick" {...swipe}>
        <PhoneMonth input={input} acts={acts} folded={folded} busyDots={miniMonthDots} />
      </div>
      <div className="cal-ag-sheet">
        <button
          type="button"
          className="oh-control cal-ag-grab"
          aria-expanded={!folded}
          aria-label={t("month")}
          onClick={() => setFolded(!folded)}
          {...swipe}
        >
          <span className="cal-ag-grab-line" />
        </button>
        {list}
      </div>
    </div>
  );
}

/** The list is near its foot when little room is left below what is drawn. */
function nearEndOfList(el: HTMLDivElement): boolean {
  return el.scrollTop + el.clientHeight > el.scrollHeight - 240;
}

function agendaGroups({
  listing,
  opened,
  pending,
  groups,
  input,
  acts,
  onRow,
  openRow,
  t,
  locale,
}: Pick<AgendaViewProps, "input" | "acts" | "onRow"> & {
  listing: ReturnType<typeof useRowStop>;
  opened?: AgendaRowData<ViewEvent>;
  pending: string | null;
  groups: ReturnType<typeof agendaDays<ViewEvent>>["days"];
  openRow: RefObject<HTMLDivElement | null>;
  t: ReturnType<typeof useText>;
  locale: ReturnType<typeof useLocale>;
}) {
  const thisYear = yearOf(input.today);
  const nameOf = (day: string) =>
    day === input.today
      ? t("today")
      : day === addDays(input.today, 1)
        ? t("tomorrow")
        : dayShort(day, locale, thisYear);
  let index = 0;
  return groups.map((g) => {
    const count = g.rows.length;
    return (
      <section key={g.day} className="cal-ag-day" aria-label={dayLong(g.day, locale, thisYear)}>
        <GroupHeading count={count ? t("count", { count }) : undefined} hot={g.today}>
          {nameOf(g.day)}
        </GroupHeading>
        {count ? (
          <div role="list" className="cal-ag-rows">
            {g.rows.map((r, dayIndex) => (
              <Row
                key={`${g.day}|${r.key}`}
                listing={listing?.(index++, dayIndex + 1, count)}
                row={r}
                day={g.day}
                input={input}
                open={r === opened}
                openRow={openRow}
                onOpen={() => {
                  if (onRow) onRow(r.item.id, g.day);
                  else acts.event(r.item.id === input.open ? null : r.item);
                }}
              />
            ))}
          </div>
        ) : listing && pending ? null : (
          <CalendarList
            label={g.today ? t("nothingToday") : t("nothing")}
            legacy={<p className="cal-ag-none">{pending ?? (g.today ? t("nothingToday") : t("nothing"))}</p>}
          />
        )}
        {g.today && <AnswerLaterGroup zone={input.zone} />}
      </section>
    );
  });
}

function AgendaTop({ scroller }: { scroller: RefObject<HTMLDivElement | null> }) {
  const t = useText("agenda");
  useKeyBindings(
    [
      {
        chord: "g g",
        label: t("top"),
        group: "navigate",
        run: () => {
          if (scroller.current) scroller.current.scrollTop = 0;
        },
      },
    ],
    "view",
  );
  return null;
}

function Row({
  listing,
  row,
  day,
  input,
  openRow,
  open,
  onOpen,
}: {
  listing?: ReturnType<NonNullable<ReturnType<typeof useRowStop>>>;
  row: AgendaRowData<ViewEvent>;
  day: string;
  input: RangeInput;
  openRow: RefObject<HTMLDivElement | null>;
  open: boolean;
  onOpen: () => void;
}) {
  const t = useText("agenda");
  const calendar = useText("calendar");
  const locale = useLocale();
  const { time, now } = rowTime({ ...row, day }, input.today, input.nowMinute);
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
  const e = row.item;
  // A letter of the organizer says it on the second line already.
  const cancelled = e.state === "off" && !("letter" in e && e.letter);
  const context = useCalendarMenu();
  const description = useRowDescription(e.waits && !("letter" in e), e.status);
  /* Without the listing the description never reaches the button, so the label carries it. */
  const extra = listing ? undefined : cancelled ? e.status?.text : description;
  const [say, fold] = foldedWords(words, row, day, input, locale);
  const content = (
    <AgendaRow
      listing={listing && { ...listing, description }}
      hold={useCalendarHold(e.id, day)}
      ref={open ? openRow : undefined}
      mark={{ kind: "calendar", tone: e.tone }}
      title={e.title}
      label={
        cancelled || extra || fold
          ? [e.title, say, e.second, ...e.people, cancelled ? calendar("edit.cancelled") : undefined, extra]
              .filter(Boolean)
              .join(" · ")
          : undefined
      }
      recordId={e.ref.event}
      saveMark={e.status?.mark}
      saving={!!e.status && !e.status.confirmed && !e.status.failed}
      time={words}
      second={[e.second, ...e.people].filter(Boolean).join(" · ") || undefined}
      now={now}
      off={e.state === "off"}
      quiet={e.state === "maybe"}
      waits={e.waits}
      open={open}
      onOpen={onOpen}
      {...context.eventProps<HTMLDivElement>(e, day)}
    />
  );
  /* Without a listing the row wears no wrapper, so the day's count would name rows it never shows. */
  return listing ? content : <div role="listitem">{content}</div>;
}

/** The phone's month over the list: a press picks the day the list starts from. */
function PhoneMonth({
  input,
  acts,
  folded,
  busyDots,
}: {
  input: RangeInput;
  acts: RangeActs;
  folded: boolean;
  busyDots?: boolean;
}) {
  const locale = useLocale();
  const grid = useMemo(
    () =>
      monthWeeks({
        month: monthOfDay(input.anchor),
        weekStart: input.weekStart,
        today: input.today,
        picked: input.anchor,
        zone: input.zone,
        zones: input.zones,
        weekNumbers: false,
        items: input.events,
        keyOf,
        open: null,
      }),
    [input.anchor, input.weekStart, input.today, input.zone, input.zones, input.events],
  );
  const weekOfAnchor = weekStartOf(input.anchor, input.weekStart);
  const weeks = folded ? grid.weeks.filter((week) => week.id === weekOfAnchor) : grid.weeks;
  const st = useText("calsearch");
  return (
    <div className="cal-ag-month">
      <MiniMonth
        size="phone"
        busyDots={busyDots}
        label={monthName(monthOfDay(input.anchor), locale, yearOf(input.today))}
        weekdays={weekdayNames(locale, input.weekStart, "narrow")}
        days={weeks.flatMap((w) =>
          w.days.map((d, index) => {
            const activity = miniDayActivity(w, index, d.more, st);
            const day = miniDay(d, input.anchor, locale, yearOf(input.today));
            return { ...day, busy: activity.busy, description: activity.description };
          }),
        )}
        onDayPress={(id) => acts.pick(id)}
      />
    </div>
  );
}
