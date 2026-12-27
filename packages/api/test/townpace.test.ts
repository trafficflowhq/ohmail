import { describe, expect, it, vi } from "vitest";
import { makePlaceSuggester, readPlaceQuestion } from "../src/calendar/places.js";
import { boxAddress, collection, loopback, placeBox } from "./_place-box.js";

/**
 * The pace, the cache, the global call count and the holds all read one clock. A correction of
 * the wall clock (a minute back or a minute forward) must not change the answers, so they read
 * the process's own elapsed clock. One draw per jump, each with its own fixture and account.
 */

interface Answer {
  state: string;
  credit: string | null;
}

const TEXTS = ["bern", "basel", "basel", "bern"];
const MOMENTS = [0, 200, 1200, 1400];

/** Four questions through one fresh suggester; the wall steps by `jump` only after the first call. */
async function draw(jump: number): Promise<{ answers: Answer[]; asks: number }> {
  const box = await placeBox();
  let wall = 1_000_000;
  let elapsed = 0;
  const spies = [
    vi.spyOn(Date, "now").mockImplementation(() => wall),
    vi.spyOn(performance, "now").mockImplementation(() => elapsed),
  ];
  try {
    box.answer(() => ({ status: 200, body: collection() }));
    const resolver = { resolve: vi.fn(loopback.resolve) };
    const suggester = makePlaceSuggester({ address: boxAddress(box), token: null }, { resolver });
    const answers: Answer[] = [];
    for (let i = 0; i < TEXTS.length; i++) {
      elapsed = MOMENTS[i]!;
      wall = 1_000_000 + elapsed + (i > 0 ? jump : 0);
      const answer = await suggester.suggest("acct-1", readPlaceQuestion({ text: TEXTS[i]! }));
      answers.push({ state: answer.state, credit: answer.credit });
      expect(answer.places).toEqual([]);
    }
    return { answers, asks: box.asked.length };
  } finally {
    for (const spy of spies) spy.mockRestore();
    await box.close();
  }
}

const STEADY: Answer[] = [
  { state: "ok", credit: "osm" },
  { state: "busy", credit: null },
  { state: "ok", credit: "osm" },
  { state: "ok", credit: "osm" },
];

describe("the town pace under a clock correction", () => {
  it("a minute back, a minute forward and no step all give the steady sequence", async () => {
    const steady = await draw(0);
    expect(steady.answers).toEqual(STEADY);
    expect(steady.asks).toBe(2);
    const back = await draw(-60_000);
    expect(back.answers).toEqual(steady.answers);
    expect(back.asks).toBe(steady.asks);
    const forward = await draw(60_000);
    expect(forward.answers).toEqual(steady.answers);
    expect(forward.asks).toBe(steady.asks);
  });
});