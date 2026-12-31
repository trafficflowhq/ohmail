import {
  dayLong,
  dayShort,
  dayNumberOf,
  isoOfDay,
  monthName,
  monthOfDay,
  spanOfView,
  weekOf,
  weekTitle,
  yearOf,
} from "@ohmail/app-logic/calendar";
import type { LayoutPlan } from "../frame/contract.js";
import type { MonthRun } from "../month/use-month-run.js";
import type { useLocale, useText } from "../text/index.js";
import { weekLayout, weekSpan } from "../week/index.js";
import { isView, type Where } from "./where.js";
import type { CalendarViewSettings } from "./view.js";

/** The first and last days the week actually shows: hidden weekends and the one-day phone week aside. */
export function shownWeek(
  anchorDay: Where["anchorDay"],
  settings: CalendarViewSettings,
  one: boolean,
): { first: string; last: string } {
  const days = one ? [anchorDay] : weekSpan(anchorDay, settings);
  return { first: isoOfDay(days[0]!), last: isoOfDay(days[days.length - 1]!) };
}

export function headingOf(
  where: Where,
  plan: LayoutPlan,
  panelOn: boolean,
  settings: CalendarViewSettings,
  monthRun: MonthRun | null,
  locale: ReturnType<typeof useLocale>,
  t: ReturnType<typeof useText>,
) {
  const { place, anchor, anchorDay, today } = where;
  const { one } = weekLayout(plan, panelOn);
  const phone = plan.device === "phone";
  const span = spanOfView(
    place === "week" && one ? "day" : isView(place) ? place : "day",
    anchor,
    settings.weekStart,
  );
  /* The head names the days the week actually shows, so weekends hidden leave them out of the dates too. */
  const shown = place === "week" && !one ? shownWeek(anchorDay, settings, one) : null;
  const shownFirst = shown ? shown.first : span.first;
  const shownLast = shown ? shown.last : span.last;
  const visibleMonth = monthRun?.month ?? monthOfDay(anchor);
  const hot = monthRun ? visibleMonth === monthOfDay(today) : span.first <= today && today <= span.last;
  const dated = isView(place) || place === "agenda";
  const thisYear = yearOf(today);
  const single = place === "day" || (place === "week" && one);
  const title = !dated
    ? t("search")
    : single
      ? phone
        ? dayShort(anchor, locale, thisYear)
        : dayLong(anchor, locale, thisYear)
      : place === "week"
        ? weekTitle(shownFirst, shownLast, locale, thisYear)
        : place === "year"
          ? yearOf(anchor)
          : monthName(visibleMonth, locale, phone ? thisYear : null);

  /* The months of a phone's list are named with their year or without it: the titles of one kind are alike. */
  const months = phone && place === "month";
  const bareMonths = months && yearOf(visibleMonth) === thisYear;

  const shortTitle = single
    ? dayShort(anchor, locale, thisYear)
    : place === "week"
      ? weekTitle(shownFirst, shownLast, locale, thisYear, true)
      : undefined;
  const weekNumber =
    settings.weekNumbers && !phone && (place === "day" || place === "week")
      ? weekOf(dayNumberOf(anchor)!, settings.weekStart).week
      : null;
  const todayNumber =
    single && !phone && hot ? new Intl.NumberFormat(locale).format(Number(today.slice(-2))) : undefined;
  return {
    one,
    phone,
    hot,
    dated,
    single,
    months,
    bareMonths,
    title,
    shortTitle,
    todayNumber,
    weekNumber,
    visibleMonth,
  };
}
