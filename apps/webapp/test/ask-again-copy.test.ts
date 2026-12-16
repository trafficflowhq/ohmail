import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import de from "../messages/de.json" with { type: "json" };
import en from "../messages/en.json" with { type: "json" };
import ohboxDe from "../../../packages/app/messages/ohbox.de.json" with { type: "json" };
import ohboxEn from "../../../packages/app/messages/ohbox.en.json" with { type: "json" };

const copies = [
  ["en", ohboxEn.ohbox],
  ["de", ohboxDe.ohbox],
] as const;

describe("Ask me again batch copy", () => {
  it.each(copies)("formats %s for singular and plural counts", (locale, messages) => {
    const t = createTranslator({ locale, messages: { ohbox: messages }, namespace: "ohbox" });
    for (const count of [1, 3]) {
      expect(t("bar.askAgainConfirm", { count })).not.toBe("");
      expect(t("bar.askAgainRules", { count })).not.toBe("");
    }
  });
});

describe("Ask again in the sender sheet", () => {
  const catalogues = [
    ["en", en],
    ["de", de],
  ] as const;

  it.each(catalogues)("confirms the sender is back in Waiting in %s", (locale, messages) => {
    const t = createTranslator({ locale, messages, namespace: "screening" });
    expect(t("toastAskAgain", { sender: "Alex" })).toBe(
      messages.screener.toastAskAgain.replace("{sender}", "Alex"),
    );
  });

  it.each(catalogues)("explains the domain rule in %s", (locale, messages) => {
    const t = createTranslator({ locale, messages, namespace: "screening" });
    expect(t("toastAskAgainDomain", { domain: "example.test" })).toBe(
      messages.screener.toastAskAgainDomain.replace("{domain}", "example.test"),
    );
  });
});
