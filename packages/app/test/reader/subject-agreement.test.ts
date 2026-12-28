import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";
import de from "../../messages/screener.de.json" with { type: "json" };
import en from "../../messages/screener.en.json" with { type: "json" };

type Values = Record<string, string | number>;

/** One sentence from a catalogue, spoken by a reader of that language. */
function said(locale: "en" | "de", key: string, values: Values): string {
  const messages = locale === "en" ? en : de;
  const t = createTranslator({
    locale,
    messages: messages as Parameters<typeof createTranslator>[0]["messages"],
    namespace: "screening" as never,
    timeZone: "UTC",
    onError: () => {},
    getMessageFallback: () => "",
  }) as unknown as (key: string, values: Values) => string;
  const text = t(key, values);
  if (text === "") throw new Error(`no sentence screening.${key} in ${locale}`);
  return text;
}

describe("the subject rule's live count agrees with its number", () => {
  it("says matches when exactly one mail matches", () => {
    expect(said("en", "subjectMatchCount", { hit: 1, total: 3 })).toBe("Goes to · 1 of 3 matches");
    expect(said("de", "subjectMatchCount", { hit: 1, total: 3 })).toBe("Geht nach · 1 von 3 passt");
  });

  it("keeps the plural wording when several mails match", () => {
    expect(said("en", "subjectMatchCount", { hit: 2, total: 3 })).toBe("Goes to · 2 of 3 match");
    expect(said("de", "subjectMatchCount", { hit: 2, total: 3 })).toBe("Geht nach · 2 von 3 passen");
  });
});
