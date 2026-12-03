import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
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
