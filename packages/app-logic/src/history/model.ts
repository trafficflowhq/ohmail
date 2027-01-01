/**
 * HISTORY'S MODEL: every letter, newest first, each with the place it is in as a word; the count; and the letter
 * open among them, as any list beside the reader. While the mirror is owed the list says so, never that nothing is
 * there. The server's store answering nothing is said with its way back.
 */
import type { EngineMessage } from "@ohmail/wire";
import { createContext, useContext, useMemo, type RefObject } from "react";
import { countWhen, listSurface, saysEmpty, zonedFields, type ThreadMark } from "@ohmail/client-engine";
import { newestFirst, usePlaceList, type PlaceList, type PlaceListInput } from "../place-list/place-list.js";
import type { ListWindow } from "../lists/list-window.js";
import { readerZone } from "../reader/head-model.js";

export interface HistoryInput extends Omit<PlaceListInput, "rows"> {
  readonly messages: readonly EngineMessage[];
  readonly conversationMarks?: ReadonlyMap<string, readonly ThreadMark[]>;
  /** Every unread letter of the list, past the drawn part too. */
  readonly unreadIds?: readonly string[];
  readonly timelineCount?: number;
  readonly timelineMonths?: readonly HistoryMonth[];
  readonly windowed?: HistoryWindow;
  readonly settled: boolean;
  readonly owed: boolean;
  /** The place a letter is in, in the person's words (Ohbox, News, a folder's name). */
  readonly placeOf: (m: EngineMessage) => string;
  readonly stamp: (iso: string) => string;
  /** The server's store did not answer: the device's recent mail stands, with a way to ask again. */
  readonly store: { readonly down: boolean; readonly retry: () => void };
}

/** A month of the list, as the month rail steps through it: its letters stand one after the other. */
export interface HistoryMonth {
  /** "2026-11" in the reader's own zone; null for the letters with no date. */
  readonly month: string | null;
  /** The slot of the month’s newest letter. */
  readonly start: number;
  readonly count: number;
}

export interface HistoryWindow {
  readonly scroller: RefObject<HTMLDivElement | null>;
  readonly window: ListWindow;
  readonly total: number;
  readonly slots: readonly (EngineMessage | "gone" | "folded" | null)[];
  readonly jump: (slot: number) => void;
}

export interface HistoryModel {
  readonly windowed?: HistoryWindow;
  readonly list: PlaceList;
  readonly conversationMarks?: HistoryInput["conversationMarks"];
  readonly unreadIds?: HistoryInput["unreadIds"];
  /** The list's months, newest first: what the month rail lays out for the room it has. */
  readonly months: readonly HistoryMonth[];
  readonly count: number | undefined;
  readonly loading: boolean;
  readonly empty: boolean;
  readonly placeOf: (m: EngineMessage) => string;
  readonly stamp: (iso: string) => string;
  readonly store: HistoryInput["store"];
}

export function useHistoryList(input: HistoryInput): HistoryModel {
  const { messages, settled, owed } = input;
  const rows = useMemo(
    () => (input.windowed ? messages : [...messages].sort(newestFirst)),
    [input.windowed, messages],
  );
  const list = usePlaceList({ ...input, rows });
  const months = useMemo(
    () => input.timelineMonths ?? monthsOf(rows, readerZone()),
    [input.timelineMonths, rows],
  );
  const facts = { settled, count: input.timelineCount ?? rows.length, pending: owed };
  const surface = listSurface(facts);
  return {
    list,
    conversationMarks: input.conversationMarks,
    unreadIds: input.unreadIds,
    months,
    windowed: input.windowed,
    count: countWhen(facts, facts.count),
    loading: surface === "skeleton" || surface === "pending",
    empty: saysEmpty(surface),
    placeOf: input.placeOf,
    stamp: input.stamp,
    store: input.store,
  };
}

/** The last day of each month, indexed by month number; February stays 28 so leap years take the slow path. */
const MONTH_LAST_DAY = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** A plain UTC stamp whose day the fast path can judge: days up to 30, the month's own last day checked against it. */
const ORDINARY_UTC_STAMP =
  /^(?!0000)\d{4}-(?:0[1-9]|1[0-2])-(?:0[2-9]|1\d|2\d|30)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{3})?Z$/;

/**
 * The month an instant stands in on the reader's calendar, "2026-11"; null for no date.
 * `zoneChecked` means the zone has been validated once already: for a UTC day strictly below the
 * last day of its month the wall-clock year and month are the UTC ones whatever the offset, because
 * no real zone is more than a day off — shifting at most a day keeps a non-last day inside the
 * month, one day off day 1 or past the last day being the only risk. February 28 and 29 stay on
 * the slow path in leap years too, so the table needs no leap correction.
 */
function monthIn(iso: string | null | undefined, zone: string, zoneChecked: boolean): string | null {
  if (zoneChecked && iso && ORDINARY_UTC_STAMP.test(iso)) {
    const day = Number(iso.slice(8, 10));
    if (day < MONTH_LAST_DAY[Number(iso.slice(5, 7))]!) return iso.slice(0, 7);
  }
  const when = iso ? new Date(iso) : null;
  if (when === null || Number.isNaN(when.getTime())) return null;
  const { year, month } = zonedFields(when, zone);
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
}

/**
 * The months of a list newest first, each with its newest letter: the released rail's segments, read off the rows.
 * A letter's month is the reader's own (the zone the store's timeline is asked in), never UTC's.
 */
export function monthsOf(rows: readonly EngineMessage[], zone: string): HistoryMonth[] {
  const out: HistoryMonth[] = [];
  const at = new Map<string | null, number>();
  let zoneChecked = false;
  for (const [start, m] of rows.entries()) {
    const month = monthIn(m.sortAt ?? m.date, zone, zoneChecked);
    if (month !== null) zoneChecked = true;
    const was = at.get(month);
    if (was === undefined) {
      at.set(month, out.length);
      out.push({ month, start, count: 1 });
    } else out[was] = { ...out[was]!, count: out[was]!.count + 1 };
  }
  return out;
}

export const HistoryModelContext = createContext<HistoryModel | null>(null);

export function useHistoryModel(): HistoryModel {
  const model = useContext(HistoryModelContext);
  if (model === null) throw new Error("History was drawn with no model above it (HistoryModelContext)");
  return model;
}
