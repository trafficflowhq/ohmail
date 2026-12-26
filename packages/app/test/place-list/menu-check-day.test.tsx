/** @vitest-environment jsdom */
/**
 * The list menu's "Checked" label must tell an older check from this morning's: a check on another
 * calendar day in the reader's zone names the day beside the clock, not only the time.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TextProvider } from "../../src/text/index.js";
import { useLastMailCheckLabel } from "../../src/place-list/list-pull.js";
import ohboxEn from "../../messages/ohbox.en.json" with { type: "json" };
import ohboxDe from "../../messages/ohbox.de.json" with { type: "json" };

const held = vi.hoisted(() => ({ stamp: "" }));

vi.mock("@ohmail/app-logic/session/pull-new-mail", () => ({ usePull: () => null }));
vi.mock("@ohmail/app-logic/mail-state/mail-state-binding", () => ({
  FACTS_POLL_MS: 30_000,
  useLastMailCheck: () => held.stamp,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function labelOf(locale: "en" | "de", checked: string): string | undefined {
  held.stamp = checked;
  const messages = locale === "en" ? ohboxEn : ohboxDe;
  const { result } = renderHook(() => useLastMailCheckLabel(true), {
    wrapper: ({ children }) => (
      <TextProvider locale={locale} messages={{ ...messages }} timeZone="Europe/Zurich">
        {children}
      </TextProvider>
    ),
  });
  return result.current;
}

it("names the day of a check made on another day", () => {
  vi.useFakeTimers({ now: new Date("2026-12-26T00:30:00Z") });
  expect(labelOf("en", "2026-12-23T23:15:00Z")).toBe("Checked 24 Dec 2026, 00:15");
  expect(labelOf("de", "2026-12-23T23:15:00Z")).toBe("Geprüft 24.12.2026, 00:15");
});

it("shows only the clock for a check made today", () => {
  vi.useFakeTimers({ now: new Date("2026-12-26T00:30:00Z") });
  expect(labelOf("en", "2026-12-25T23:15:00Z")).toBe("Checked 00:15");
  expect(labelOf("de", "2026-12-25T23:15:00Z")).toBe("Geprüft 00:15");
});
