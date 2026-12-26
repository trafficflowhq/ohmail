/** @vitest-environment jsdom */
/**
 * The chooser names the day it really books: in the small hours the first answer is this morning, or today where the
 * hour is a later one, in both languages, and the press books that very instant for every picked letter.
 */
import { act as settle, cleanup, fireEvent, render, screen } from "@testing-library/react";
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

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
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
  expect(en.item(/^This morning/).textContent).toBe("This morning09:00");
  expect(en.item(/^Next week/).textContent).toBe("Next weekMon 28 Dec, 09:00");
  expect(screen.queryByRole("menuitem", { name: /^Tomorrow/ })).toBeNull();
  fireEvent.click(en.item(/^This morning/));
  expect(en.act.mock.calls).toEqual([[at(26, 9)]]);
  cleanup();
  const de = chooser("de", EARLY);
  expect(screen.getByRole("menu", { name: "Wieder auftauchen · 3" })).toBeTruthy();
  expect(de.item(/^Heute Morgen/).textContent).toBe("Heute Morgen09:00");
  expect(de.item(/^Nächste Woche/).textContent).toBe("Nächste WocheMo 28 Dez., 09:00");
});

it("an afternoon hour booked for the same day is today, and the hour typed next names its own day", () => {
  const en = chooser("en", EARLY);
  const hour = (value: string) => fireEvent.change(screen.getByLabelText("Time"), { target: { value } });
  hour("14:30");
  expect(en.item(/^Today/).textContent).toBe("Today14:30");
  hour("01:30");
  expect(en.item(/^Tomorrow/).textContent).toBe("Tomorrow01:30");
  hour("14:30");
  fireEvent.click(en.item(/^Today/));
  expect(en.act.mock.calls).toEqual([[at(26, 14, 30)]]);
  cleanup();
  chooser("de", EARLY);
  fireEvent.change(screen.getByLabelText("Uhrzeit"), { target: { value: "14:30" } });
  expect(screen.getByRole("menuitem", { name: /^Heute/ }).textContent).toBe("Heute14:30");
});

it("the word turns at midnight under an open menu, and the press still books the morning it named", () => {
  const { act, store, item } = chooser("en", new Date(Date.UTC(2026, 11, 26, 23, 59, 50)));
  expect(item(/^Tomorrow/).textContent).toBe("Tomorrow09:00");
  settle(() => void vi.advanceTimersByTime(10_000));
  expect(item(/^This morning/).textContent).toBe("This morning09:00");
  fireEvent.click(item(/^This morning/));
  expect(act.mock.calls).toEqual([[at(27, 9)]]);
  expect(store).not.toHaveBeenCalled();
});

it("a menu left open past the booked day names the next morning again", () => {
  const { act, item } = chooser("en", MIDDAY);
  vi.setSystemTime(new Date(Date.UTC(2026, 11, 28, 12)));
  settle(() => void window.dispatchEvent(new Event("focus")));
  expect(item(/^Next week/).textContent).toBe("Next weekMon 4 Jan, 09:00");
  fireEvent.click(item(/^Tomorrow/));
  expect(act.mock.calls).toEqual([[at(29, 9)]]);
});

it("keeps Tomorrow and the next day's booking at midday", () => {
  const { act, item, onClose } = chooser("en", MIDDAY);
  expect(item(/^Tomorrow/).textContent).toBe("Tomorrow09:00");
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
