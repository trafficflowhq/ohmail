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

/* The closed fixture: the import is settled and closed, the waiting list empty. */
const closedValue = {
  model: {
    queueSettled: true,
    queueAnswered: true,
    waitingSource: "store",
    waitingCount: 0,
    waiting: [],
    decided: [],
    failedAtGate: [],
    screenedOut: [],
    spam: [],
  },
  beside: {
    facts: { settled: true, owed: false, notOrganizingYet: null, storeImportOpen: false },
    junk: NONE,
  },
};

it("withholds the verdict while a failed sender still needs review", () => {
  const failing = {
    ...closedValue,
    model: { ...closedValue.model, failedAtGate: [{ id: "one" }] },
  };
  expect(summaryOf(failing, "en")?.value).toBeUndefined();
  expect(summaryOf(failing, "en")?.count).toBeUndefined();
  expect(summaryOf(failing, "de")?.value).toBeUndefined();
});

it("withholds the verdict while a decided sender is still shown", () => {
  const kept = {
    ...closedValue,
    model: { ...closedValue.model, decided: [{ sender: { id: "one" } }] },
  };
  expect(summaryOf(kept, "en")?.value).toBeUndefined();
  expect(summaryOf(kept, "de")?.value).toBeUndefined();
});

it("says every sender is decided once no letter is left", () => {
  expect(summaryOf(closedValue, "en")?.value).toBe("All decided");
  expect(summaryOf(closedValue, "de")?.value).toBe("Alle entschieden");
});
