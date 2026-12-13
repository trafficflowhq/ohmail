import { createTranslator } from "use-intl/core";
import { expect, it } from "vitest";
import ohboxEn from "../../messages/ohbox.en.json" with { type: "json" };
import ohboxDe from "../../messages/ohbox.de.json" with { type: "json" };
import screenEn from "../../messages/screener.en.json" with { type: "json" };
import screenDe from "../../messages/screener.de.json" with { type: "json" };

for (const locale of ["en", "de"] as const) {
  const en = locale === "en";
  const t = createTranslator({
    locale,
    messages: en ? { ...ohboxEn, ...screenEn } : { ...ohboxDe, ...screenDe },
  });
  it(`names Earlier without a date beside Undo in ${locale}`, () => {
    expect(t("ohbox.toastResurfaceDone", { when: "November", count: 1 })).toBe(
      en ? "Your mail is in Earlier." : "Die Mail liegt in „Früher“.",
    );
    expect(t("ohbox.toastResurfaceDone", { when: "November", count: 2 })).toBe(
      en ? "Your mail is in Earlier." : "Die Mails liegen in „Früher“.",
    );
  });
  it(`explains when a quick Move will redirect future mail in ${locale}`, () => {
    expect(t("screening.toastPileRerouted", { count: 1, place: "News" })).toBe(
      en
        ? "1 message is now in News. Future mail will go there when Undo ends."
        : "1 Mail ist jetzt in News. Nach Ablauf der Frist landen neue Mails dort.",
    );
  });
  it(`keeps rule details in the move sheet and confirms just the result in ${locale}`, () => {
    const sender = "International Workshop for Ceramics";
    const place = "News";
    expect(t("screening.toastRuledMoved", { count: 1, sender, place })).toBe(
      en ? "1 message is now in News." : "1 Mail ist jetzt in News.",
    );
    expect(t("screening.toastRuledMoved", { count: 12, sender, place })).toBe(
      en ? "12 messages are now in News." : "12 Mails sind jetzt in News.",
    );
    expect(t("screening.footWillRule", { sender })).toContain(sender);
  });
}
