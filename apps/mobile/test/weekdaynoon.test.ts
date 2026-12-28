/**
 * The widget's full spoken dates. Week and month cells draw a bare number, so this test reads the Kotlin
 * source as a contract: each cell must also carry a content description with weekday, month and, for
 * today, the localized "today" prefix, and the month's empty cells must stay untappable. No Android runtime.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE = fileURLToPath(
  new URL(
    "../modules/ohmail-calendar/android/src/main/java/app/ohmail/calendar/CalendarWidgets.kt",
    import.meta.url,
  ),
);
/** The Kotlin without its comments and with single spaces, so what is asserted is what the code does. */
const code = readFileSync(SOURCE, "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "")
  .replace(/\s+/g, " ");

const week = code.slice(code.indexOf("private fun week("), code.indexOf("private fun month("));
const month = code.slice(code.indexOf("private fun month("), code.indexOf("private class Taps"));
const helper = code.slice(
  code.indexOf("private fun dateName"),
  code.indexOf("private fun eventTime") !== -1 ? code.indexOf("private fun eventTime") : undefined,
);

function after(haystack: string, first: string, second: string) {
  const atFirst = haystack.indexOf(first);
  const atSecond = haystack.indexOf(second);
  expect(atFirst, `missing: ${first}`).toBeGreaterThan(-1);
  expect(atSecond, `missing: ${second}`).toBeGreaterThan(-1);
  expect(atSecond, `${second} must follow ${first}`).toBeGreaterThan(atFirst);
}

describe("the widget gives its week and month dates full spoken names", () => {
  it("describes the tapped day after drawing it, in both Week and Month", () => {
    after(week, "drawWidgetLabel(weekDates[index]", "setContentDescription(weekDates[index]");
    expect(week).toContain(
      "setContentDescription(weekDates[index], dateName(context, entry.day, entry.today, zone, locale))",
    );
    expect(week).toContain("setOnClickPendingIntent(weekDates[index], tap.day(entry.day))");
    after(month, "drawWidgetLabel(id, context", "setContentDescription(id,");
    expect(month).toContain("val date = if (day in 1..model.days) WidgetModel.Day(model.year, model.month, day, 0) else null");
    expect(month).toContain("setContentDescription(id, date?.let { dateName(context, it, day == model.today, zone, locale) })");
    expect(month).toContain("setOnClickPendingIntent(id, date?.let { tap.day(it) })");
  });

  it("builds the name from the day at local noon in the supplied zone and locale", () => {
    expect(helper).toContain("private fun dateName(context: Context, day: WidgetModel.Day, today: Boolean");
    expect(helper).toContain("java.util.Calendar.getInstance(zone)");
    expect(helper).toContain("clear()");
    expect(helper).toContain("set(day.year, day.month - 1, day.dom, 12, 0)");
    expect(helper).toContain("stamp(c.timeInMillis, android.text.format.DateFormat.getBestDateTimePattern(locale, \"yMMMMEEEEd\"), zone, locale)");
    expect(helper).toContain("context.getString(R.string.ohcal_widget_today) + \", \"");
    expect(/if \(today\)/.test(helper)).toBe(true);
  });

  it("keeps empty month cells silent and untappable, still drawing the numbers", () => {
    expect(month).toContain("drawWidgetLabel(id, context, if (day in 1..model.days) day.toString() else \"\"");
    expect(month).toContain("setContentDescription(id, date?.let {");
    expect(month).toContain("setOnClickPendingIntent(id, date?.let { tap.day(it) })");
  });
});