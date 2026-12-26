/** @vitest-environment jsdom */
/**
 * The chooser names the day it really books: in the small hours "tomorrow" is today's coming morning, so its line shows
 * that day in both languages, and the press books that very instant for every picked letter.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResurfaceMenu } from "../../src/reader/actions/ResurfaceMenu.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import readerDe from "../../messages/reader.de.json" with { type: "json" };
import readerEn from "../../messages/reader.en.json" with { type: "json" };

vi.mock("@ohmail/app-logic/reader", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/reader")>()),
  readerZone: () => "UTC",
}));

type Lang = "en" | "de";
const MESSAGES: Record<Lang, Messages> = { en: readerEn as Messages, de: readerDe as Messages };
const EARLY = new Date(Date.UTC(2026, 11, 26, 2));
const MIDDAY = new Date(Date.UTC(2026, 11, 26, 12));
const at = (day: number, hour: number, minute = 0) =>
  new Date(Date.UTC(2026, 11, day, hour, minute)).toISOString();

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function chooser(lang: Lang, now: Date, booked = true) {
  vi.setSystemTime(now);
  const act = vi.fn((_when: string | null) => booked);
  const store = vi.fn(async () => undefined);
  const onClose = vi.fn();
  render(
    <TextProvider locale={lang} messages={MESSAGES[lang]} timeZone="UTC">
      <ResurfaceMenu
        open
        phone={false}
        onClose={onClose}
        anchor={document.body}
        count={3}
        act={act}
        stored="09:00"
        store={store}
      />
    </TextProvider>,
  );
  const item = (name: RegExp) => screen.getByRole("menuitem", { name });
  return { act, store, onClose, item };
}

it("names the booked day when the small hours bring the morning today", () => {
  const en = chooser("en", EARLY);
  expect(screen.getByRole("menu", { name: "Resurface · 3" })).toBeTruthy();
  expect(en.item(/^Tomorrow/).textContent).toBe("Tomorrow26 Dec 2026, 09:00");
  fireEvent.click(en.item(/^Tomorrow/));
  expect(en.act.mock.calls).toEqual([[at(26, 9)]]);
  cleanup();
  const de = chooser("de", EARLY);
  expect(screen.getByRole("menu", { name: "Wieder auftauchen · 3" })).toBeTruthy();
  expect(de.item(/^Morgen/).textContent).toBe("Morgen26.12.2026, 09:00");
});

it("keeps Tomorrow and the next day's booking at midday", () => {
  const { act, item, onClose } = chooser("en", MIDDAY);
  expect(item(/^Tomorrow/).textContent).toBe("TomorrowSun 09:00");
  fireEvent.click(item(/^Tomorrow/));
  expect(act.mock.calls).toEqual([[at(27, 9)]]);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("Now is no date, and Cancel is no answer; neither keeps an hour", () => {
  const now = chooser("en", MIDDAY);
  fireEvent.change(screen.getByLabelText("Time"), { target: { value: "07:30" } });
  fireEvent.click(now.item(/^Now$/));
  expect(now.act.mock.calls).toEqual([[null]]);
  expect(now.store).not.toHaveBeenCalled();
  cleanup();
  const left = chooser("en", MIDDAY);
  fireEvent.click(left.item(/^Cancel$/));
  expect(left.act).not.toHaveBeenCalled();
  expect(left.onClose).toHaveBeenCalledTimes(1);
});

it("another hour is kept once the letters are booked at it, and not where nothing was booked", () => {
  for (const booked of [true, false]) {
    const { act, store, item } = chooser("en", MIDDAY, booked);
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "07:30" } });
    fireEvent.click(item(/^Tomorrow/));
    expect(act.mock.calls).toEqual([[at(27, 7, 30)]]);
    expect(store.mock.calls).toEqual(booked ? [["07:30"]] : []);
    cleanup();
  }
});
