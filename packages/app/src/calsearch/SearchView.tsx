/**
 * SEARCH: a field, and the events it finds among what this device holds, by day, upcoming first. A slip
 * in a word is forgiven and said as what it was read as; the span searched is said. A press on a hit
 * takes the calendar to its day with the event open. The field sends nothing by itself: there is no form.
 * Clearing with the keyboard puts the caret back into the field; a pointer press does not.
 */
import { ZoneNotice } from "../calendar/ZoneNotice.js";
import { eventRowLabel, useCalendarHold, useRowDescription } from "../calendar/row-stop.js";
import { calendarComposing } from "../calendar/event-card-keys.js";
import { CalendarList, useMailPatterns } from "../calendar/patterns.js";
import { useCalendarMenu } from "../calendar/event-menu-trigger.js";
import { usePendingEvents } from "../calendar/CalendarFirstStep.js";
import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Button, Empty, Icon, KeyHint, Tag } from "@ohmail/ui/base";
import { GroupHeading } from "@ohmail/ui/mail";
import { AgendaRow } from "@ohmail/ui/calendar";
import {
  clockTime,
  dayDate,
  dayShort,
  readDateQuery,
  weekdayDateQuery,
  yearOf,
  type DayId,
  type RangeActs,
  type RangeInput,
  type SearchHit,
  type ViewEvent,
} from "@ohmail/app-logic/calendar";
import { revealInScroller } from "@ohmail/app-logic/lists/list-window";
import { chordMatches } from "@ohmail/app-logic/keys";
import { findCalendarEvents } from "./find.js";
import { useLocale, useText } from "../text/index.js";
import "./calsearch.css";

export interface SearchViewProps {
  readonly input: RangeInput;
  readonly acts: RangeActs;
  /** What is typed: the route's words. */
  readonly query: string;
  readonly onQuery: (q: string) => void;
  /** The span this device holds, said under the results; null while it is not known. */
  readonly held: { readonly from: DayId; readonly to: DayId } | null;
}

function useFound(query: string, { events, today, zone, zones }: RangeInput) {
  return useMemo(() => {
    const weekday = weekdayDateQuery(query, today);
    const date = weekday ?? readDateQuery(query, today);
    return {
      date,
      ...findCalendarEvents(query, events, today, zone, zones, date ?? undefined, weekday !== null),
    };
  }, [query, events, today, zone, zones]);
}

export function SearchView({ input, acts, query, onQuery, held }: SearchViewProps) {
  const pending = usePendingEvents();
  const t = useText("calsearch");
  const locale = useLocale();
  const found = useFound(query, input);
  const thisYear = yearOf(input.today);
  const { at, listRef, setCursor, preview, listing, openDate, keys, firstHit } = useSearchCursor(found, acts);
  const readAsId = useId();
  const countId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const describedBy = [found.readAs ? readAsId : null, found.any ? countId : null].filter(Boolean).join(" ");
  const days = groupHits(found.hits);
  let n = firstHit - 1;
  const date = found.date;
  return (
    <div className="oh-cal-sheet cal-sr" data-device={input.device} data-date-query={date ? "" : undefined}>
      <div className="cal-sr-top">
        <label className="cal-sr-field">
          <Icon name="search" size={20} />
          <input
            ref={inputRef}
            type="search"
            className="oh-text cal-sr-input"
            value={query}
            placeholder={t("placeholder")}
            aria-label={t("field")}
            aria-describedby={describedBy || undefined}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="search"
            onChange={(e) => {
              setCursor(0);
              onQuery(e.target.value);
            }}
            onKeyDown={keys}
          />
          {found.readAs ? (
            <span className="cal-sr-read">
              <Tag>{found.readAs}</Tag>
              <span hidden id={readAsId}>
                {t("readAs", { words: found.readAs })}
              </span>
            </span>
          ) : null}
          {found.any ? (
            <span className="oh-text cal-sr-count" id={countId}>
              {t("count", { count: found.hits.length })}
            </span>
          ) : null}
          {query ? (
            <Button
              kind="quiet"
              size="s"
              icon="x"
              label={t("clear")}
              onPress={(event) => {
                if (event.detail === 0) inputRef.current?.focus({ preventScroll: true });
                setCursor(0);
                onQuery("");
              }}
            />
          ) : null}
        </label>
      </div>
      <div className="cal-sr-list" data-scroll="calsearch" ref={listRef}>
        {date ? (
          <DateHit
            listing={listing(0, 1, 1)}
            title={dayShort(date, locale, thisYear)}
            cursor={at === 0}
            open={() => openDate(date)}
          />
        ) : null}
        {days.map((d) => (
          <section key={d.day} className="cal-sr-day">
            {date === d.day ? null : (
              <GroupHeading hot={d.day === input.today}>{dayShort(d.day, locale, thisYear)}</GroupHeading>
            )}
            <div role="list">
              {d.hits.map((h, i) => {
                n++;
                return (
                  <div key={h.key} className="cal-sr-hit" role={preview ? undefined : "listitem"}>
                    <EventHit
                      listing={listing(n, i + 1, d.hits.length)}
                      hit={h}
                      cursor={n === at}
                      open={preview && input.open === h.item.id}
                      reveal={preview ? acts.event : acts.reveal}
                      phone={input.device === "phone"}
                    />
                  </div>
                );
              })}
            </div>
          </section>
        ))}
        {found.any && !date && !found.hits.length && !found.unplaced ? (
          preview ? (
            <CalendarList label={t("nothing")} />
          ) : pending ? (
            <p className="oh-text">{pending}</p>
          ) : (
            <Empty label={t("nothing")} />
          )
        ) : null}
        <ZoneNotice events={found.hits.map((hit) => hit.item)} pending={found.unplaced} />
        {found.any && held ? (
          <p className={input.device === "phone" ? "oh-vh" : "oh-text cal-sr-held"}>
            {t("held", {
              from: dayDate(held.from, locale, thisYear),
              to: dayDate(held.to, locale, thisYear),
            })}
          </p>
        ) : null}
      </div>
    </div>
  );
}

type Listing = import("react").ComponentProps<typeof AgendaRow>["listing"];
function DateHit({
  title,
  cursor,
  open,
  listing,
}: {
  listing: Listing;
  title: string;
  cursor: boolean;
  open: () => void;
}) {
  const calendar = useText("calendar");
  const row = (
    <AgendaRow
      listing={listing}
      mark={{ kind: "mail", icon: "calendar" }}
      title={title}
      time=""
      second={calendar("goToDate")}
      tag={
        <KeyHint shown unsaid>
          ↵
        </KeyHint>
      }
      cursor={cursor}
      onOpen={open}
    />
  );
  /* The date button stands alone in its list of one; the event lists count apart from it. */
  return (
    <div className="cal-sr-day" role="list">
      {listing ? row : <div role="listitem">{row}</div>}
    </div>
  );
}

function EventHit({
  open,
  listing,
  hit,
  cursor,
  reveal,
  phone,
}: {
  open: boolean;
  listing: Listing;
  hit: SearchHit<ViewEvent>;
  cursor: boolean;
  reveal: RangeActs["reveal"];
  phone: boolean;
}) {
  const t = useText("calsearch");
  const calendar = useText("calendar");
  const locale = useLocale();
  const menu = useCalendarMenu();
  const { item, startMinute, endMinute } = hit;
  // A later letter says its word on the second line already, so the row does not also ask to answer.
  const description = useRowDescription(item.waits && !("letter" in item), item.status);
  const time =
    startMinute === null
      ? t("allDay")
      : endMinute === null || endMinute === startMinute
        ? clockTime(startMinute, locale)
        : t("span", { from: clockTime(startMinute, locale), to: clockTime(endMinute, locale) });
  return (
    <AgendaRow
      open={open}
      listing={listing && { ...listing, description }}
      hold={useCalendarHold(item.id, hit.day)}
      {...(listing && menu.eventProps<HTMLDivElement>(item, hit.day))}
      tinted
      cursor={cursor}
      mark={{ kind: "calendar", tone: item.tone }}
      title={item.title}
      label={eventRowLabel(item, time, calendar, Boolean(listing))}
      time={phone ? "" : time}
      second={[phone ? time : "", item.second, ...item.people].filter(Boolean).join(" · ") || undefined}
      off={item.state === "off"}
      quiet={item.state === "maybe"}
      saveMark={item.status?.mark}
      waits={item.waits}
      onOpen={() => reveal(item)}
    />
  );
}

function groupHits(hits: readonly SearchHit<ViewEvent>[]) {
  const days: { day: DayId; hits: SearchHit<ViewEvent>[] }[] = [];
  for (const h of hits) {
    const last = days.at(-1);
    if (last && last.day === h.day) last.hits.push(h);
    else days.push({ day: h.day, hits: [h] });
  }
  return days;
}

function useSearchCursor(found: ReturnType<typeof useFound>, acts: RangeActs) {
  /* The row the keys stand on: a place in the list, never the list. */
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const firstHit = found.date ? 1 : 0;
  const lastRow = Math.max(0, found.hits.length + firstHit - 1);
  const at = Math.min(cursor, lastRow);
  /* A list that shrinks pulls the cursor back at once, so Enter never stands on a row that is gone. */
  if (cursor !== at) setCursor(at);
  const preview = useMailPatterns();
  const listing = (index: number, position: number, total: number) =>
    preview ? { position, total, stop: index === at, select: () => setCursor(index) } : undefined;
  const openDate = (day: DayId) => acts.view("day", day);

  /* Set only by the arrows that move the cursor, so nothing else scrolls the list. */
  const pendingReveal = useRef(false);
  useLayoutEffect(() => {
    if (!pendingReveal.current) return;
    pendingReveal.current = false;
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>("[data-cursor]");
    if (list && row) revealInScroller(list, row);
  }, [at, listRef]);

  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    // While an input method composes, its arrows belong to it, not to the cursor.
    if (calendarComposing(e.nativeEvent)) return;
    const down = chordMatches("ArrowDown", e.nativeEvent);
    if (down || chordMatches("ArrowUp", e.nativeEvent)) {
      e.preventDefault();
      const next = Math.max(0, Math.min(lastRow, at + (down ? 1 : -1)));
      if (next !== at) {
        setCursor(next);
        pendingReveal.current = true;
      }
    } else if (chordMatches("Enter", e.nativeEvent)) {
      e.preventDefault();
      if (found.date && at === 0) return openDate(found.date);
      const hit = found.hits[at - firstHit];
      if (hit) (preview ? acts.event : acts.reveal)(hit.item);
    }
  };
  return { at, listRef, setCursor, preview, listing, openDate, keys, firstHit };
}
