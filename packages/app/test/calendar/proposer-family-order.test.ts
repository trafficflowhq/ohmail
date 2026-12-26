import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";
import { proposalDetails } from "../../src/calendar/proposal-card.js";
import calendarDe from "../../messages/calendar.de.json" with { type: "json" };
import calendarEn from "../../messages/calendar.en.json" with { type: "json" };

type Lang = "en" | "de";

const TRANSLATIONS: Readonly<Record<Lang, unknown>> = {
  en: calendarEn,
  de: calendarDe,
};

function readTags(name: string | undefined, lang: Lang): readonly { text: string; hot: boolean }[] {
  const t = createTranslator({
    locale: lang,
    messages: TRANSLATIONS[lang] as Parameters<typeof createTranslator>[0]["messages"],
    namespace: "calendar" as never,
    timeZone: "UTC",
    onError: () => {},
    getMessageFallback: () => "",
  }) as unknown as Parameters<typeof proposalDetails>[5];
  const actions = {
    start: () => {},
    proposal: {
      card: () => ({
        outgoing: null,
        incoming: {
          id: "one",
          from: { name, address: "north@example.test" },
          invitation: { proposal: {} },
        },
      }),
      shortWhen: () => "14:00",
      when: () => "",
      baseOf: () => null,
      open: () => {},
      canKeep: false,
      currentTime: () => "13:00",
      keep: () => {},
    },
  } as unknown as Parameters<typeof proposalDetails>[0];
  const event = { id: "one" } as unknown as Parameters<typeof proposalDetails>[1];
  const { tags } = proposalDetails(actions, event, [], "2026-12-26", false, t);
  return tags;
}

describe("the incoming proposal tag keeps a family name in surname order whole", () => {
  it("keeps a comma-carrying name whole in both languages", () => {
    expect(readTags(" North, Pine ", "en")[0]?.text).toBe("North, Pine proposes 14:00");
    expect(readTags(" North, Pine ", "de")[0]?.text).toBe("North, Pine schlägt 14:00 vor");
  });

  it("keeps the first word of a plain name in both languages", () => {
    expect(readTags("Pine North", "en")[0]?.text).toBe("Pine proposes 14:00");
    expect(readTags("Pine North", "de")[0]?.text).toBe("Pine schlägt 14:00 vor");
  });

  it("falls back to the address when the name is blank", () => {
    expect(readTags("   ", "en")[0]?.text).toBe("north@example.test proposes 14:00");
  });
});
