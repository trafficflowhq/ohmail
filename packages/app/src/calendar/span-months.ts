/**
 * THE OCCURRENCES OF A SPAN, WORKED OUT MONTH BY MONTH: a month once worked out stands while the span moves over it, so
 * a scroll by a week works out nothing again. What a span is handed is cut to it, with a day to either side.
 */
import {
  addDays,
  dayOfIso,
  daySpanOf,
  isoOfDay,
  monthOfDay,
  occurrencesIn,
  shiftMonth,
  type ZoneSource,
} from "@ohmail/app-logic/calendar";

type Input = Parameters<typeof occurrencesIn>[0];
type Made = ReturnType<typeof occurrencesIn>;

const firstOf = (month: string): string => `${month}-01`;

/** The expansion of these events, of any span asked for. Months far from the last span asked for are let go. */
export function spanMonths(from: Omit<Input, "query">): (query: Input["query"]) => Made {
  const made = new Map<string, Made>();
  const monthMade = (month: string): Made => {
    const kept = made.get(month);
    if (kept !== undefined) return kept;
    const first = dayOfIso(firstOf(month))!;
    const last = dayOfIso(addDays(firstOf(shiftMonth(month, 1)), -1))!;
    const worked = occurrencesIn({ ...from, query: { from: first, to: last } });
    made.set(month, worked);
    return worked;
  };
  return (query) => {
    const [first, last] = [isoOfDay(query.from), isoOfDay(query.to)];
    /* A month is worked out over its own ends, so the months the span touches hold all of its days. */
    const [begin, stop] = [monthOfDay(first), monthOfDay(last)];
    const [open, closed] = [addDays(first, -1), addDays(last, 1)];
    for (const month of made.keys()) {
      if (month < shiftMonth(begin, -1) || month > shiftMonth(stop, 1)) made.delete(month);
    }
    const months: Made[] = [];
    for (let month = begin; month <= stop; month = shiftMonth(month, 1)) months.push(monthMade(month));
    /* A time whose zone is not known here stands on the day its own clock writes, and on that day alone. */
    const reaches = (time: Parameters<typeof daySpanOf>[0]): boolean => {
      const days = daySpanOf(time, from.zone, from.zones);
      if (days !== null) return days.first <= closed && days.last >= open;
      if (time.start.kind !== "zoned") return true;
      const written = isoOfDay({ ...time.start.wall, kind: "date" });
      return written >= first && written <= last;
    };
    /* An event over the end of a month stands in both: it is handed on once. */
    const shown = new Map<string, Made["shown"][number]>();
    const hiddenBusy = new Map<string, Made["hiddenBusy"][number]>();
    for (const part of months) {
      for (const one of part.shown) {
        const id = JSON.stringify([one.record.id, one.key, one.day]);
        if (!shown.has(id) && reaches(one.occurrence)) shown.set(id, one);
      }
      for (const busy of part.hiddenBusy) if (reaches(busy)) hiddenBusy.set(JSON.stringify(busy), busy);
    }
    return {
      shown: [...shown.values()],
      hiddenBusy: [...hiddenBusy.values()],
      capped: months.some((part) => part.capped),
      stoppedBy: [...new Set(months.flatMap((part) => part.stoppedBy))],
    };
  };
}
