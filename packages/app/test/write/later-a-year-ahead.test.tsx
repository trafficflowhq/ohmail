/** @vitest-environment jsdom */
/**
 * Send later and the year's limit: the card reaches no month past a year ahead, and the last day it does reach —
 * booked at the time it came with — is refused with the sentence about the year, its confirm off. A day next month
 * stands as it is: no sentence, the button on. The card alone is drawn; the times are the shell's own.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
import sharedEn from "../../messages/shared.en.json" with { type: "json" };
import writeEn from "../../messages/write.en.json" with { type: "json" };

const ZONE = "Europe/Zurich";
const FLOOR = 3 * 60_000;
const WORDS = { ...sharedEn, ...writeEn } as Messages;
const W = writeEn.write.later;
/** December 2026 in UTC: Zurich is one hour on. */
const at = (day: number, hour: number) => new Date(Date.UTC(2026, 11, day, hour));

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

function cardAt(now: Date) {
  vi.setSystemTime(now);
  const onPick = vi.fn();
  render(
    <TextProvider locale="en" messages={WORDS} timeZone={ZONE}>
      <WriteAbove writing={{} as never} beside={{ later } as never}>
        <Later
          anchor={document.body}
          onClose={vi.fn()}
          onPick={onPick}
          forward={false}
          hasFiles={false}
          attaching={[]}
          narrow={false}
        />
      </WriteAbove>
    </TextProvider>,
  );
  return { onPick };
}

const line = (name: RegExp) => screen.getByRole("menuitem", { name });
const monthOn = () => screen.getByRole("button", { name: /Next month/ }) as HTMLButtonElement;
const dayWith = (name: RegExp) => screen.getByRole("button", { name });
const confirm = () => screen.getByRole("button", { name: W.confirm }) as HTMLButtonElement;

describe("Send later and the year's limit", () => {
  it("the last day the card reaches, at the time it came with, is refused with the year's sentence", () => {
    const { onPick } = cardAt(at(26, 11));
    fireEvent.click(line(new RegExp(`^${W.pick}`)));
    // Twelve steps reach the last month the card can reach; one past it, the way on is off.
    for (let i = 0; i < 12; i++) fireEvent.click(monthOn());
    expect(monthOn().disabled).toBe(true);
    fireEvent.click(dayWith(/\b26\b/));
    expect(screen.getByText(W.overAYear)).toBeTruthy();
    expect(confirm().disabled).toBe(true);
    fireEvent.click(confirm());
    expect(onPick).not.toHaveBeenCalled();
  });

  it("a day next month stands as it is: no sentence, the button on", () => {
    const { onPick } = cardAt(at(26, 11));
    fireEvent.click(line(new RegExp(`^${W.pick}`)));
    fireEvent.click(monthOn());
    fireEvent.click(dayWith(/\b15\b/));
    expect(screen.queryByText(W.overAYear)).toBeNull();
    expect(confirm().disabled).toBe(false);
    fireEvent.click(confirm());
    expect(onPick).toHaveBeenCalledTimes(1);
  });
});
