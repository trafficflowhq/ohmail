import { createTranslator } from "use-intl/core";
import { expect, it } from "vitest";
import de from "../../messages/settings-menu.de.json" with { type: "json" };

const t = createTranslator({
  locale: "de",
  messages: de as Parameters<typeof createTranslator>[0]["messages"],
  namespace: "settingsMenu" as never,
  timeZone: "UTC",
  onError: () => {},
  getMessageFallback: () => "",
}) as unknown as (key: string, values: Record<string, number>) => string;

it("says wartet for a single sender waiting in screener settings", () => {
  expect(t("screenerWaiting", { count: 1 })).toBe("1 wartet");
});

it("says warten for more than one sender waiting", () => {
  expect(t("screenerWaiting", { count: 1200 })).toBe("1.200 warten");
});
