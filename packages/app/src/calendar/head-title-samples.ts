import { addDays, dayLong, dayShort, monthName, weekTitle } from "@ohmail/app-logic/calendar";
import type { CalendarHeadProps } from "@ohmail/ui/calendar";
import type { CalendarPlaceId } from "../frame/contract.js";

const SAMPLE_MONTHS = Array.from({ length: 12 }, (_, month) => `2088-${String(month + 1).padStart(2, "0")}`);

export function titleSamples(
  place: CalendarPlaceId,
  single: boolean,
  phone: boolean,
  locale: string,
  bareMonths: boolean,
): CalendarHeadProps["titleSamples"] {
  // Include the year, two-digit days, all month names, and the longest month with every weekday.
  const referenceYear = "2087";
  if (single) {
    const longest = SAMPLE_MONTHS.reduce((a, b) =>
      monthName(a, locale).length >= monthName(b, locale).length ? a : b,
    );
    const days = new Set([
      ...SAMPLE_MONTHS.map((month) => `${month}-28`),
      ...Array.from({ length: 7 }, (_, day) => addDays(`${longest}-22`, day)),
    ]);
    return [...days].map((day) => {
      const short = dayShort(day, locale, referenceYear);
      return { full: phone ? short : dayLong(day, locale, referenceYear), short };
    });
  }
  if (place === "week") {
    const spans = [
      ...SAMPLE_MONTHS.map((month) => [`${month}-22`, `${month}-28`] as const),
      ["2088-12-27", "2089-01-02"] as const,
    ];
    return spans.map(([first, last]) => ({
      full: weekTitle(first, last, locale, referenceYear),
      short: weekTitle(first, last, locale, referenceYear, true),
    }));
  }
  if (place === "year") return [{ full: "2088" }];
  return SAMPLE_MONTHS.map((month) => ({
    full: monthName(month, locale, null),
    narrow: bareMonths ? monthName(month, locale) : undefined,
  }));
}
