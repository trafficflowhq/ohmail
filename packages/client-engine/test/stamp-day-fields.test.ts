import { messageStampWithBand } from "../src/stamp.js";
import { expect, it, vi } from "vitest";

/**
 * EACH DATE READ ONCE WHEN STAMPING. `messageStamp` needs both instants' wall-clock fields: the
 * date's to name the day and month, and now's to band the row and compare years. Reusing the two
 * field sets keeps `now` read once per row — the old code read it twice on every dated row and
 * never on a same-day one.
 */

const ZONE = "Europe/Zurich";
const NOW = new Date("2026-12-28T12:00:00.000Z");

const SAMPLE = [
  { date: "2026-11-30T23:55:00Z", text: "1 Dec", band: "day" },
  { date: "2025-12-31T22:00:00Z", text: "31 Dec 2025", band: "day" },
  { date: "2026-12-26T10:15:00Z", text: "Sat 11:15", band: "day" },
  { date: "2026-12-28T01:03:00Z", text: "02:03", band: "clock" },
] as const;

it("stamps the sample and reads now once per row, never twice", () => {
  const spy = vi.spyOn(NOW, "getTime");
  try {
    const answers = SAMPLE.map(({ date }) => messageStampWithBand({ date }, NOW, ZONE, "en"));
    for (const [i, { text, band }] of SAMPLE.entries()) {
      expect(answers[i].text, text).toBe(text);
      expect(answers[i].band).toBe(band);
    }
    expect(spy.mock.calls.length).toBe(4);
  } finally {
    spy.mockRestore();
  }
});