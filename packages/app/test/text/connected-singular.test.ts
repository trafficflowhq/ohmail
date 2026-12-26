import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";
import mailboxesDe from "../../messages/mailboxes.de.json" with { type: "json" };
import mailboxesEn from "../../messages/mailboxes.en.json" with { type: "json" };

/**
 * One connected mailbox is said in the singular: the count clause follows one or many, while the
 * limit keeps its own plural and the rest of the sentence stays as it is.
 */

type Lang = "en" | "de";
const WORDS: Record<Lang, Record<string, unknown>> = { en: mailboxesEn, de: mailboxesDe };

function say(lang: Lang, limit: number, count: number): string {
  const t = createTranslator({
    locale: lang,
    messages: WORDS[lang] as Parameters<typeof createTranslator>[0]["messages"],
    namespace: "mailboxes" as never,
    timeZone: "Europe/Zurich",
  });
  return t("refused_mailbox_limit_reached" as never, { limit, count } as never);
}

describe("the limit message with one connected mailbox", () => {
  it("says one is connected in both languages", () => {
    expect(say("en", 1, 1)).toContain("This account may have 1 mailbox and 1 is connected.");
    expect(say("de", 1, 1)).toContain("Dieser Account darf 1 Postfach haben, und 1 ist verbunden.");
  });

  it("keeps the plural for two", () => {
    expect(say("en", 1, 2)).toContain("1 mailbox and 2 are connected.");
    expect(say("de", 1, 2)).toContain("1 Postfach haben, und 2 sind verbunden.");
  });
});
