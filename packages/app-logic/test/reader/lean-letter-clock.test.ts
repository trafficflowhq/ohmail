import { describe, expect, it, vi } from "vitest";

vi.mock("@ohmail/client-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/client-engine")>();
  return { ...actual, fullDateTime: vi.fn(actual.fullDateTime) };
});

import {
  appointmentStamp,
  clock,
  dateClock,
  fullDateTime,
  weekdayClock,
  zonedDayNumber,
} from "@ohmail/client-engine";
import { headStamp } from "../../src/reader/head-model.js";

const ref = await vi.importActual<typeof import("@ohmail/client-engine")>("@ohmail/client-engine");
const NOW = new Date("2026-12-25T12:00:00.000Z");
const ZONE = "Europe/Zurich";
const words = { yesterday: (time: string) => `Y ${time}` };

/** The head's stamp as the old rule calculated it, for the answers to be checked against. */
const oldHeadStamp = (
  iso: string,
  now: Date,
  zone: string,
  locale: string,
): { when: string; full: string; short: string } => {
  const at = new Date(iso);
  const time = clock(at, zone);
  const full = ref.fullDateTime(at, zone, locale);
  const yearOf = (d: Date): string => /\b(\d{4}),/.exec(ref.fullDateTime(d, zone, locale))?.[1] ?? "";
  if (appointmentStamp(at, now, zone, locale) === time) return { when: time, full, short: time };
  const short = dateClock(at, zone, locale).slice(0, -(time.length + 2));
  if (zonedDayNumber(now, zone) - zonedDayNumber(at, zone) === 1)
    return { when: words.yesterday(time), full, short: words.yesterday(time) };
  const year = yearOf(at);
  const day = `${weekdayClock(at, zone, locale).split(" ")[0] ?? ""} ${short}`;
  return {
    when: year === yearOf(now) ? `${day} ${time}` : `${day} ${year} ${time}`,
    full,
    short,
  };
};

describe("the head's stamp formats one full form per letter", () => {
  it("answers every when, full and short as the old rule did", () => {
    for (const hoursBack of [0, 37, 74, 8880]) {
      const iso = new Date(NOW.getTime() - hoursBack * 3600000).toISOString();
      for (const locale of ["en", "de"]) {
        expect(headStamp(iso, NOW, ZONE, locale, words)).toEqual(oldHeadStamp(iso, NOW, ZONE, locale));
      }
    }
  });

  it.each(["en", "de"])("in %s a pass of many letters formats one full form per letter", (locale) => {
    vi.mocked(fullDateTime).mockClear();
    for (let i = 0; i < 300; i++) {
      const iso = new Date(NOW.getTime() - i * 37 * 3600000).toISOString();
      headStamp(iso, NOW, ZONE, locale, words);
    }
    expect(vi.mocked(fullDateTime)).toHaveBeenCalledTimes(300 + 1); // and once for the year of now
  });
});
