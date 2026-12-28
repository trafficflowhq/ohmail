/**
 * The waiting capsule beside the doorbell count, named for talking devices: what the source holds here is only what the
 * Kotlin says — no Android build runs. The name the standalone bell builds — the localized doorbell word, the number,
 * freshness, comma-space joined — is the same one the waiting capsule gets after its label is drawn, so the two numbers
 * side by side are each named; a hidden capsule lets the nullable call clear its description. Nothing else changes.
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

describe("the waiting capsule keeps the doorbell count's name", () => {
  it("names the capsule with the localized bell word and its number, after the draw and before the Screener tap", () => {
    const helper = source.indexOf("fun bellName(number: Int?, freshness: String?): String");
    const bell = source.indexOf("if (bell) {");
    expect(helper).toBeGreaterThan(-1);
    expect(helper).toBeLessThan(bell);
    const body = source.slice(helper, bell);
    expect(body).toContain("context.getString(R.string.ohmail_widget_doorbell)");
    expect(body).toContain("number?.toString()");
    expect(body).toContain("freshness");
    expect(body).toContain(').joinToString(", ")');
    expect(source).toContain(
      "val capsule = waiting.takeIf { !later && waiting > 0 && (wide || large) && !short }",
    );
    const draw = source.indexOf(
      "views.drawWidgetLabel(R.id.mail_widget_capsule, context, capsule?.toString(),",
    );
    const named = source.indexOf("views.setContentDescription(R.id.mail_widget_capsule,");
    const tap = source.indexOf("views.setOnClickPendingIntent(R.id.mail_widget_capsule,");
    expect(draw).toBeGreaterThan(-1);
    expect(named).toBeGreaterThan(draw);
    expect(tap).toBeGreaterThan(named);
    expect(source).toContain(
      'views.setOnClickPendingIntent(R.id.mail_widget_capsule, active?.let { open(context, it.generation, "screener") })',
    );
  });

  it("clears the capsule description through the nullable call when the capsule is hidden", () => {
    expect(source).toContain(
      "views.setContentDescription(R.id.mail_widget_capsule, capsule?.let { bellName(it, null) })",
    );
    expect(source).toContain("fun bellName(number: Int?, freshness: String?): String");
    expect(source).toContain("listOfNotNull(");
  });

  it("keeps the standalone count's amount and freshness words through the same helper", () => {
    expect(source).toContain(
      "views.setContentDescription(R.id.mail_widget_count, bellName(amount, freshnessWords))",
    );
    const bell = source.indexOf("if (bell) {");
    const helper = source.indexOf("fun bellName(number: Int?, freshness: String?): String");
    const body = source.slice(helper, bell);
    // A null amount must drop out of the name rather than print, as before.
    expect(body).toContain("listOfNotNull(");
    expect(body).toContain("number?.toString()");
  });
});