/** @vitest-environment jsdom */
/**
 * Send later left open: its words follow the reader's day over midnight, a press books the moment its line showed, and
 * a moment that has passed books nothing. The times are the shell's own; the card alone is drawn.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setFormatWords } from "@ohmail/app-logic/text";
import {
  composedLocalInput,
  localInputValue,
  scheduleLabel,
  sendLaterMornings,
  todayEvening,
} from "@ohmail/app-logic/text/format";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { WriteAbove } from "../../src/write/above.js";
import { Later } from "../../src/write/verbs/Later.js";
import sharedDe from "../../messages/shared.de.json" with { type: "json" };
import sharedEn from "../../messages/shared.en.json" with { type: "json" };
import writeDe from "../../messages/write.de.json" with { type: "json" };
import writeEn from "../../messages/write.en.json" with { type: "json" };

const ZONE = "Europe/Zurich";
const FLOOR = 3 * 60_000;
const WORDS = {
  en: { ...sharedEn, ...writeEn } as Messages,
  de: { ...sharedDe, ...writeDe } as Messages,
};
const W = writeEn.write.later;
/** December 2026 in UTC: Zurich is one hour on. The 26th is a Saturday. */
const at = (day: number, hour: number, minute = 0, second = 0) =>
  new Date(Date.UTC(2026, 11, day, hour, minute, second));

/** The times as the shell names them (`writing-of.ts`). */
const later = {
  options: (now: number) => {
    const evening = todayEvening(new Date(now)).instant;
    const { tomorrow, monday } = sendLaterMornings(new Date(now));
    return [
      ...(evening.getTime() - now > FLOOR ? [{ id: "evening", at: evening.toISOString() }] : []),
      { id: "tomorrow", at: tomorrow },
      ...(monday === null ? [] : [{ id: "monday", at: monday }]),
    ];
  },
  floor: (now: number) => now + FLOOR,
  label: (iso: string) => scheduleLabel(iso, new Date()),
  seed: (now: number) => localInputValue(new Date(now + FLOOR).toISOString()),
  compose: (value: string, notBefore: number) => {
    const booked = composedLocalInput(value, new Date(notBefore));
    return booked && { at: booked.instant.toISOString(), shifted: null };
  },
  useFiles: () => null,
  zone: () => ZONE,
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  setFormatWords({ locale: () => "en", zone: () => ZONE, translatorOf: () => null });
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  setFormatWords(null);
  vi.useRealTimers();
});

function cardAt(now: Date, lang: "en" | "de" = "en") {
  vi.setSystemTime(now);
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(
    <TextProvider locale={lang} messages={WORDS[lang]} timeZone={ZONE}>
      <WriteAbove writing={{} as never} beside={{ later } as never}>
        <Later
          anchor={document.body}
          onClose={onClose}
          onPick={onPick}
          forward={false}
          hasFiles={false}
          attaching={[]}
          narrow={false}
        />
      </WriteAbove>
    </TextProvider>,
  );
  return { onPick, onClose };
}
const line = (name: RegExp) => screen.getByRole("menuitem", { name });
const gone = (name: RegExp) => expect(screen.queryByRole("menuitem", { name })).toBeNull();
const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
/** The machine slept, and the window comes back. */
const wakeAt = (now: Date) => {
  vi.setSystemTime(now);
  act(() => void window.dispatchEvent(new Event("focus")));
};

describe("Send later open over midnight", () => {
  it.each([
    ["en", /^Tomorrow morning/, /^This morning/],
    ["de", /^Morgen früh/, /^Heute Morgen/],
  ] as const)(
    "says this morning from midnight on, and books the morning it showed (%s)",
    (lang, tomorrow, today) => {
      const { onPick, onClose } = cardAt(at(26, 22, 59, 50), lang);
      expect(line(tomorrow).textContent).toContain("Sun 09:00");
      pass(10_000);
      gone(tomorrow);
      expect(line(today).textContent).toContain("09:00");
      fireEvent.click(line(today));
      expect(onPick.mock.calls).toEqual([[at(27, 8).toISOString()]]);
      expect(onClose).toHaveBeenCalledTimes(1);
    },
  );

  it("its key and its Monday book what they showed, too", () => {
    const { onPick } = cardAt(at(26, 22, 59, 50));
    pass(10_000);
    fireEvent.keyDown(line(/^This morning/), { key: "2" });
    fireEvent.click(line(/^Monday morning/));
    expect(onPick.mock.calls).toEqual([[at(27, 8).toISOString()], [at(28, 8).toISOString()]]);
  });

  it("an evening that is over leaves the card with its day, and the morning stays what it was", () => {
    const { onPick } = cardAt(at(26, 16));
    expect(line(/^This evening/).textContent).toContain("18:00");
    pass(7 * 3_600_000);
    gone(/^This evening/);
    fireEvent.click(line(/^This morning/));
    expect(onPick.mock.calls).toEqual([[at(27, 8).toISOString()]]);
  });

  it("a card left open past its morning is worked out again when the window comes back", () => {
    const { onPick } = cardAt(at(26, 16));
    wakeAt(at(28, 11));
    expect(line(/^Tomorrow morning/).textContent).toContain("Tue 09:00");
    fireEvent.click(line(/^Tomorrow morning/));
    expect(onPick.mock.calls).toEqual([[at(29, 8).toISOString()]]);
  });
});

describe("a moment that has passed under the open card", () => {
  it("books nothing, by press or by key: the lines are drawn again, and the next press books what they say", () => {
    const { onPick, onClose } = cardAt(at(26, 16));
    vi.setSystemTime(at(26, 17, 30));
    fireEvent.click(line(/^This evening/));
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    gone(/^This evening/);
    vi.setSystemTime(at(27, 8, 30));
    fireEvent.keyDown(line(/^Tomorrow morning/), { key: "2" });
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(line(/^Tomorrow morning/));
    expect(onPick.mock.calls).toEqual([[at(28, 8).toISOString()]]);
  });

  it("a time of one's own that has passed says so and books nothing", () => {
    const { onPick, onClose } = cardAt(at(26, 11));
    fireEvent.click(line(new RegExp(`^${W.pick}`)));
    fireEvent.change(screen.getByLabelText(W.time, { selector: "input" }), { target: { value: "12:30" } });
    vi.setSystemTime(at(26, 12));
    fireEvent.click(screen.getByRole("button", { name: W.confirm }));
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(W.past)).toBeTruthy();
  });
});
