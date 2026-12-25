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

it("counts the pending decisions into the details in both languages", () => {
  const value = {
    model: {
      queueSettled: true,
      waitingCount: 2,
      screenedOut: [{}, {}],
      spam: [{}],
      pendingCounts: { screened: 2, spam: 1 },
    },
    beside: { facts: { owed: false }, junk: NONE },
  };
  expect(summaryOf(value, "en")).toEqual({
    value: "2 waiting",
    detail: "4 screened out · 2 in Spam",
    count: "2",
  });
  expect(summaryOf(value, "de")).toEqual({
    value: "2 warten",
    detail: "4 aussortiert · 2 im Spam",
    count: "2",
  });
});

it("keeps the plain lengths when nothing is pending", () => {
  const value = {
    model: { queueSettled: true, waitingCount: 2, screenedOut: [{}, {}], spam: [{}] },
    beside: { facts: { owed: false }, junk: NONE },
  };
  expect(summaryOf(value, "en")?.detail).toBe("2 screened out · 1 in Spam");
  expect(summaryOf(value, "de")?.detail).toBe("2 aussortiert · 1 im Spam");
});

it("shows only screened beside a Junk port", () => {
  const value = {
    model: {
      queueSettled: true,
      waitingCount: 2,
      screenedOut: [{}, {}],
      spam: [{}],
      pendingCounts: { screened: 2, spam: 1 },
    },
    beside: { facts: { owed: false }, junk: {} },
  };
  expect(summaryOf(value, "en")?.detail).toBe("4 screened out");
});

it("keeps the detail away while the copy lags or the facts are owed", () => {
  const base = {
    model: {
      queueSettled: true,
      waitingCount: 2,
      screenedOut: [{}, {}],
      spam: [{}],
      pendingCounts: { screened: 2, spam: 1 },
    },
  };
  const behind = { ...base, model: { ...base.model, copyBehind: true } };
  expect(
    summaryOf({ ...behind, beside: { facts: { owed: false }, junk: NONE } }, "en")?.detail,
  ).toBeUndefined();
  const owed = {
    ...base,
    beside: { facts: { owed: true }, junk: NONE },
  };
  expect(summaryOf(owed, "en")?.detail).toBeUndefined();
});
