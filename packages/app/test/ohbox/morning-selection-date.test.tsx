/** @vitest-environment jsdom */
/**
 * The resurface verb names the day it really books: in the small hours "tomorrow" is today's coming
 * morning, so the label shows that day in both languages, while the press still books the instant.
 */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { OhboxListModel } from "@ohmail/app-logic/ohbox";
import { useSelectionVerbs } from "../../src/ohbox/selection-verbs.js";
import { TextProvider, type Messages, useText } from "../../src/text/index.js";
import ohboxDe from "../../messages/ohbox.de.json" with { type: "json" };
import ohboxEn from "../../messages/ohbox.en.json" with { type: "json" };

const fixture = vi.hoisted(() => ({ now: "2026-12-26T02:00:00.000Z" }));

vi.mock("../../src/frame/room.js", () => ({ useResurfaceTime: () => ({ stored: "09:00" }) }));
vi.mock("../../src/tags/preference.js", () => ({ useTagsPreference: () => ({ enabled: true }) }));
vi.mock("@ohmail/app-logic/session/day-clock", () => ({
  useNowAt: () => () => new Date(fixture.now),
}));

type Lang = "en" | "de";
const MESSAGES: Record<Lang, Messages> = { en: ohboxEn as Messages, de: ohboxDe as Messages };

function resurfaceVerb(lang: Lang, now: string) {
  fixture.now = now;
  const runBulk = vi.fn();
  const { result } = renderHook(
    () =>
      useSelectionVerbs(
        { keys: [], runBulk } as unknown as OhboxListModel,
        useText("ohbox"),
        { current: null },
        "Ctrl",
        {},
      ),
    {
      wrapper: ({ children }) => (
        <TextProvider locale={lang} messages={MESSAGES[lang]} timeZone="UTC">
          {children}
        </TextProvider>
      ),
    },
  );
  return { verb: result.current.find(({ id }) => id === "resurface"), runBulk };
}

it("names the booked day when the small hours bring the morning today", () => {
  const en = resurfaceVerb("en", "2026-12-26T02:00:00.000Z");
  expect(en.verb?.label).toBe("Resurface · 26 Dec 2026, 09:00");
  expect(resurfaceVerb("de", "2026-12-26T02:00:00.000Z").verb?.label).toBe(
    "Wieder auftauchen · 26.12.2026, 09:00",
  );
  en.verb?.onPress?.(document.createElement("div"));
  expect(en.runBulk).toHaveBeenCalledWith("resurface", {
    resurfaceAt: "2026-12-26T09:00:00.000Z",
  });
});

it("keeps Tomorrow and the next day's booking at midday", () => {
  const { verb, runBulk } = resurfaceVerb("en", "2026-12-26T12:00:00.000Z");
  expect(verb?.label).toBe("Resurface · Tomorrow, 09:00");
  verb?.onPress?.(document.createElement("div"));
  expect(runBulk).toHaveBeenCalledWith("resurface", {
    resurfaceAt: "2026-12-27T09:00:00.000Z",
  });
});
