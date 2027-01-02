/**
 * SEARCH: a field, and the events it finds among what this device holds, by day, upcoming first. A slip
 * in a word is forgiven and said as what it was read as; the span searched is said. A press on a hit
 * takes the calendar to its day with the event open. The field sends nothing by itself: there is no form.
 * Clearing with the keyboard puts the caret back into the field; a pointer press does not.
 */
import { ZoneNotice } from "../calendar/ZoneNotice.js";
import { eventRowLabel, useCalendarHold, useRowDescription } from "../calendar/row-stop.js";
import { calendarComposing } from "../calendar/event-card-keys.js";
import { spokenState } from "../calendar/chip-label.js";
import { CalendarList, useMailPatterns } from "../calendar/patterns.js";
import { useCalendarMenu } from "../calendar/event-menu-trigger.js";
import { usePendingEvents } from "../calendar/CalendarFirstStep.js";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button, Empty, Icon, KeyHint, Tag } from "@ohmail/ui/base";
import { GroupHeading } from "@ohmail/ui/mail";
import { AgendaRow } from "@ohmail/ui/calendar";
import {
  clockTime,
  dayDate,
  dayShort,
  yearOf,
  type DayId,
  type RangeActs,
  type RangeInput,
  type SearchHit,
  type ViewEvent,
} from "@ohmail/app-logic/calendar";
import { revealInScroller } from "@ohmail/app-logic/lists/list-window";
import { chordMatches } from "@ohmail/app-logic/keys";
import { isModalOpen } from "@ohmail/app-logic/session/modal-gate";
import { useFound } from "./search-found.js";
import { useLocale, useText } from "../text/index.js";
import "./calsearch.css";

export interface SearchViewProps {
  readonly input: RangeInput;
  readonly acts: RangeActs;
  /** What is typed: the route's words. */
  readonly query: string;
  readonly focusOnEntry?: boolean;
  readonly onQuery: (q: string) => void;
  /** The span this device holds, said under the results; null while it is not known. */
  readonly held: { readonly from: DayId; readonly to: DayId } | null;
}

export function SearchView({ input, acts, query, onQuery, held, focusOnEntry }: SearchViewProps) {
  const pending = usePendingEvents();
  const t = useText("calsearch");
  const locale = useLocale();
  const found = useFound(query, input);
  const thisYear = yearOf(input.today);
  const { at, listRef, preview, listing, openDate, firstHit, field, reset, say } = useSearchCursor(
    found,
    acts,
    locale,
    thisYear,
  );
  const inputRef = useRef<HTMLInputElement>(null);
  const entered = useRef(false);
  useLayoutEffect(() => {
    if (entered.current) return;
    entered.current = true;
    const field = inputRef.current;
    if (!focusOnEntry || query !== "" || !field) return;
    if (isModalOpen(field.ownerDocument)) return;
    field.focus({ preventScroll: true });
  }, [focusOnEntry, query]);

  const days = groupHits(found.hits);
  let n = firstHit - 1;
  const date = found.date;
  return (
    <div className="oh-cal-sheet cal-sr" data-device={input.device} data-date-query={date ? "" : undefined}>
      <FieldRow
        found={found}
        query={query}
        onQuery={onQuery}
        reset={reset}
        field={field}
        inputRef={inputRef}
      />
      <span className="oh-vh" role="status" aria-atomic="true">
        {say}
      </span>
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

/** The search field, its read-as note, the count and the way back to empty. */
function FieldRow({
  inputRef,
  found,
  query,
  onQuery,
  reset,
  field,
}: {
  readonly inputRef: { current: HTMLInputElement | null };
  readonly found: ReturnType<typeof useFound>;
  readonly query: string;
  readonly onQuery: (q: string) => void;
  readonly reset: () => void;
  readonly field: {
    readonly onBlur: () => void;
    readonly onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
  };
}) {
  const t = useText("calsearch");
  const readAsId = useId();
  const countId = useId();
  const describedBy = [found.readAs ? readAsId : null, found.any ? countId : null].filter(Boolean).join(" ");
  return (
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
            reset();
            onQuery(e.target.value);
          }}
          {...field}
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
              reset();
              onQuery("");
            }}
          />
        ) : null}
      </label>
    </div>
  );
}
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

function useSearchCursor(
  found: ReturnType<typeof useFound>,
  acts: RangeActs,
  locale: string,
  thisYear: string,
) {
  /* The row the keys stand on: a place in the list, never the list. */
  const [cursor, setCursor] = useState(0);
  /* Whether an arrow has walked the cursor off the field; the live words say a row only while set. */
  const [navigated, setNavigated] = useState(false);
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
  /* The event under the cursor: what Enter opens, and what the live words name. */
  const active = found.hits[at - firstHit];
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
    if (e.repeat && chordMatches("/", e.nativeEvent)) return e.preventDefault();
    const down = chordMatches("ArrowDown", e.nativeEvent);
    if (down || chordMatches("ArrowUp", e.nativeEvent)) {
      e.preventDefault();
      const next = Math.max(0, Math.min(lastRow, at + (down ? 1 : -1)));
      if (next !== at) {
        setCursor(next);
        setNavigated(true);
        pendingReveal.current = true;
      }
    } else if (chordMatches("Enter", e.nativeEvent)) {
      e.preventDefault();
      if (found.date && at === 0) return openDate(found.date);
      if (active) (preview ? acts.event : acts.reveal)(active.item);
    }
  };
  /* Typing or clearing sends the walk back to the top and hushes the words; blur only hushes. */
  const reset = () => {
    setNavigated(false);
    setCursor(0);
  };
  const calendar = useText("calendar");
  const say = walkedWords(navigated, at, found.hits.length, found.date, active, locale, thisYear, calendar);
  const field = { onBlur: () => setNavigated(false), onKeyDown: keys };
  return { at, listRef, preview, listing, openDate, firstHit, field, reset, say, active, navigated };
}

/** The live words for a walk: the day it stands on, its clock where there is one, and the title. */
function walkedWords(
  walking: boolean,
  at: number,
  count: number,
  date: DayId | null,
  active: SearchHit<ViewEvent> | undefined,
  locale: string,
  thisYear: string,
  calendar: Parameters<typeof spokenState>[2],
): string {
  if (!walking) return "";
  if (date && at === 0) return dayShort(date, locale, thisYear);
  if (!active) return "";
  const words = [
    dayShort(active.day, locale, thisYear),
    active.startMinute === null ? null : clockTime(active.startMinute, locale),
    active.item.title,
    active.item.state === "off" ? spokenState("off", "letter" in active.item, calendar) : null,
  ]
    .filter((word): word is string => word !== null)
    .join(" ");
  /* Two events with the same words read as one; the position in the whole list tells them apart. */
  return count > 1 ? `${words} (${at + 1 - (date ? 1 : 0)}/${count})` : words;
}
