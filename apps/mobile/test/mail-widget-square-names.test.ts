/**
 * The mail widget's square pictures, named for talking devices: what the source holds here is only what the Kotlin says —
 * no Android build runs. With details off, a strip item and a regular row show tappable squares alone; each clickable
 * parent must say what it is (the widget's public label — Ohbox or the answer widget's label — and its one-based place),
 * and rows already named by a visible time or details keep those words instead. Nothing of sender, subject, identifier,
 * time or count enters the name.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCES = fileURLToPath(
  new URL("../modules/ohmail-calendar/android/src/main/java/app/ohmail/calendar/", import.meta.url),
);

/** The Kotlin without its comments and with plain spacing, so what is asserted is what the code does. */
const source = (
  readFileSync(join(SOURCES, "MailWidgets.kt"), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/\s+/g, " ")
).trim();

describe("the mail widget names its squares when they stand alone", () => {
  it("names the strip parent and the regular row parent alike, with the one-based place", () => {
    expect(source).toContain(
      "item.setContentDescription(R.id.mail_widget_strip_item, if (details == null) rowName(index) else null) " +
        "item.setOnClickPendingIntent(R.id.mail_widget_strip_item,",
    );
    expect(source).toContain(
      "views.setContentDescription(id, if (details == null && !showTime) rowName(index) else null) " +
        "views.setOnClickPendingIntent(id,",
    );
  });

  it("clears the description when a visible time or details already names the row", () => {
    expect(source).toContain(
      "item.setContentDescription(R.id.mail_widget_strip_item, if (details == null) rowName(index) else null)",
    );
    expect(source).toContain(
      "views.setContentDescription(id, if (details == null && !showTime) rowName(index) else null)",
    );
    // What the null branches let speak must still be drawn.
    expect(source).toContain("item.drawWidgetLabel(R.id.mail_widget_strip_details, context,");
    expect(source).toContain("views.drawWidgetLabel(rowDetails[index], context,");
    expect(source).toContain(
      "if (showTime) views.drawWidgetLabel(rowTimes[index], context, format.format(Date(row.getLong(\"at\"))), font = R.font.hanken_400)",
    );
  });

  it("names a row only from the widget's public label and its one-based place", () => {
    const start = source.indexOf("fun rowName(index: Int): String");
    const end = source.indexOf("if (shortWide)", start);
    const body = source.slice(start, end);
    expect(start).toBeGreaterThan(-1);
    expect(body).toContain(
      "context.getString(if (later) R.string.ohmail_widget_answer_later else R.string.ohmail_widget_ohbox)",
    );
    expect(body).toContain("index + 1");
    for (const privateWord of ["sender", "subject", "getString(\"squares\")", "getLong(\"at\")", "getInt("]) {
      expect(body).not.toContain(privateWord);
    }
  });

  it("defines the helper beside the rows it names, before both clicks use it", () => {
    const rows = source.indexOf("val rows = record?.getJSONArray(");
    const helper = source.indexOf("fun rowName(index: Int): String");
    const firstUse = source.indexOf("item.setContentDescription(R.id.mail_widget_strip_item");
    expect(rows).toBeGreaterThan(-1);
    expect(helper).toBeGreaterThan(rows);
    expect(firstUse).toBeGreaterThan(helper);
  });
});