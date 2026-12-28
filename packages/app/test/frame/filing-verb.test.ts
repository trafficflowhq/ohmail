import { createTranslator } from "use-intl/core";
import { describe, expect, it } from "vitest";
import frameDe from "../../messages/frame.de.json" with { type: "json" };
import frameEn from "../../messages/frame.en.json" with { type: "json" };

/**
 * The filing sentence follows one or many: German "1 wird … einsortiert", never "1 werden".
 */

type Lang = "en" | "de";
const MESSAGES: Record<Lang, Record<string, unknown>> = { en: frameEn, de: frameDe };

function say(lang: Lang, count: number): string {
  const t = createTranslator({
    locale: lang,
    messages: MESSAGES[lang] as Parameters<typeof createTranslator>[0]["messages"],
    namespace: "frame" as never,
    timeZone: "UTC",
  });
  return t("connection.filing.count" as never, { count } as never);
}

describe("the filing count sentence", () => {
  it("says one is being filed in the singular in German", () => {
    expect(say("de", 1)).toContain("1 wird auf deinem Mailserver einsortiert");
  });

  it("keeps the plural for two in German", () => {
    expect(say("de", 2)).toContain("2 werden auf deinem Mailserver einsortiert");
  });

  it("keeps the English wording for one and two", () => {
    expect(say("en", 1)).toContain("Filing 1 on your mail server");
    expect(say("en", 2)).toContain("Filing 2 on your mail server");
  });
});
