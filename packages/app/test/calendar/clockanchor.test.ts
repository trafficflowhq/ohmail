import { describe, expect, it } from "vitest";
import { createTranslator } from "use-intl/core";
import en from "../../messages/calendar.en.json";
import de from "../../messages/calendar.de.json";
import { eventDetails } from "../../src/calendar/event-card-details.js";
import type { Text } from "../../src/text/index.js";

describe("a second clock time keeps its own sentence in the repeat row", () => {
  const english = createTranslator({ locale: "en", namespace: "calendar", messages: en }) as Text;
  const german = createTranslator({ locale: "de", namespace: "calendar", messages: de }) as Text;
  const start = { kind: "zoned", value: "20261116T090000", zone: "Europe/Zurich" };

  function repeatRow(t: Text, locale: string, rules: string[]) {
    const record = {
      writes: [],
      invitees: [],
      alarms: [],
      organizer: null,
      start,
      repeat: { rules, added: [], excluded: [] },
    } as unknown as Parameters<typeof eventDetails>[0];
    return eventDetails(record, undefined, null, t, locale).filter(
      (row) => row.label === t("edit.repeatLabel"),
    );
  }

  function bothSentences(t: Text, locale: string, second: string) {
    return new Intl.ListFormat(locale).format([
      t("repeat.everyDay"),
      t("actions.repeat.rule", { rule: second }),
    ]);
  }

  it("names the whole rule of a later hour beside the day sentence, in en and de", () => {
    const second = "FREQ=DAILY;BYHOUR=17";
    for (const [locale, t] of [
      ["en", english],
      ["de", german],
    ] as const) {
      const rows = repeatRow(t, locale, ["FREQ=DAILY;BYHOUR=9", second]);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.children).toBe(bothSentences(t, locale, second));
    }
  });

  it("names the whole rule of another minute beside the day sentence, in en and de", () => {
    const second = "FREQ=DAILY;BYMINUTE=30";
    for (const [locale, t] of [
      ["en", english],
      ["de", german],
    ] as const) {
      const rows = repeatRow(t, locale, ["FREQ=DAILY;BYHOUR=9", second]);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.children).toBe(bothSentences(t, locale, second));
    }
  });

  it("says the day sentence once when the same rule is stored twice", () => {
    for (const [locale, t] of [
      ["en", english],
      ["de", german],
    ] as const) {
      const rows = repeatRow(t, locale, ["FREQ=DAILY;BYHOUR=9", "FREQ=DAILY;BYHOUR=9"]);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.children).toBe(t("repeat.everyDay"));
    }
  });
});
