/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import { NONE } from "../../src/host/index.js";
import { TextProvider } from "../../src/text/index.js";
import { ScreenerAboveContext, type ScreenerAboveValue } from "../../src/screener/contract.js";
import { useScreenerSummary } from "../../src/settings/screener/summary.js";
import en from "../../messages/settings-menu.en.json" with { type: "json" };
import de from "../../messages/settings-menu.de.json" with { type: "json" };

function summaryOf(value: unknown, locale: "en" | "de") {
  const { result } = renderHook(() => useScreenerSummary(), {
    wrapper: ({ children }) => (
      <TextProvider locale={locale} messages={locale === "en" ? en : de}>
        <ScreenerAboveContext.Provider value={value as unknown as ScreenerAboveValue}>
          {children}
        </ScreenerAboveContext.Provider>
      </TextProvider>
    ),
  });
  return result.current;
}

const importingValue = {
  model: {
    queueSettled: true,
    queueAnswered: true,
    waitingSource: "store",
    waitingCount: 0,
    screenedOut: [],
    spam: [],
  },
  beside: {
    facts: { settled: true, owed: false, notOrganizingYet: null, storeImportOpen: true },
    junk: NONE,
  },
};

it("holds back the verdict while the server still imports senders", () => {
  expect(summaryOf(importingValue, "en")?.value).toBeUndefined();
  expect(summaryOf(importingValue, "de")?.value).toBeUndefined();
});

it("says the queue is decided once the import is closed", () => {
  const closed = {
    ...importingValue,
    beside: {
      ...importingValue.beside,
      facts: { ...importingValue.beside.facts, storeImportOpen: false },
    },
  };
  expect(summaryOf(closed, "en")?.value).toBe("All decided");
  expect(summaryOf(closed, "de")?.value).toBe("Alle entschieden");
});

it("still says how many wait while the import is open", () => {
  const waiting = { ...importingValue, model: { ...importingValue.model, waitingCount: 3 } };
  expect(summaryOf(waiting, "en")?.value).toContain("3");
  expect(summaryOf(waiting, "de")?.value).toContain("3");
});
