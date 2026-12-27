import { describe, expect, it } from "vitest";
import { makePlaceSuggester, readPlaceQuestion } from "../src/calendar/places.js";
import { boxAddress, collection, loopback, placeBox } from "./_place-box.js";

interface Answer {
  state: string;
  places: unknown[];
  credit: string | null;
}

/**
 * A server error now keeps the geocoder away as long as its Retry-After asks, within the same
 * bounds as the 503's; without a readable header it waits the usual hold. One draw per moment,
 * each with its own fixture box and account.
 */
const wanted = (states: string[]): Answer[] => states.map((s) => ({ state: s, places: [], credit: s === "ok" ? "osm" : null }));

/** One question at each moment through one fresh suggester: the first call fails, later ones recover. */
async function draw(status: number, header: string, moments: number[]): Promise<{ answers: Answer[]; asks: number[] }> {
  const box = await placeBox();
  let elapsed = 0;
  let calls = 0;
  try {
    box.answer(() => {
      calls += 1;
      return calls === 1 ? { status, headers: { "retry-after": header } } : { status: 200, body: collection() };
    });
    const suggester = makePlaceSuggester({ address: boxAddress(box), token: null }, { resolver: loopback, now: () => elapsed });
    const answers: Answer[] = [];
    const asks: number[] = [];
    for (const moment of moments) {
      elapsed = moment;
      const answer = await suggester.suggest("acct-1", readPlaceQuestion({ text: "basel" }));
      answers.push({ state: answer.state, places: answer.places, credit: answer.credit });
      asks.push(box.asked.length);
    }
    return { answers, asks };
  } finally {
    await box.close();
  }
}

describe("a server error's Retry-After", () => {
  it("the short wait expires and the next question is asked again", async () => {
    const one = await draw(500, "1", [0, 1000]);
    expect(one.answers).toEqual(wanted(["down", "ok"]));
    expect(one.asks).toEqual([1, 2]);
    const sister = await draw(503, "1", [0, 1000]);
    expect(sister.answers).toEqual(one.answers);
    expect(sister.asks).toEqual(one.asks);
  });

  it("the long wait holds through five seconds and lifts at twenty", async () => {
    const long = await draw(500, "20", [0, 5000, 20000]);
    expect(long.answers).toEqual(wanted(["down", "down", "ok"]));
    expect(long.asks).toEqual([1, 1, 2]);
    const sister = await draw(503, "20", [0, 5000, 20000]);
    expect(sister.answers).toEqual(long.answers);
    expect(sister.asks).toEqual(long.asks);
  });

  it("an unreadable header falls back to the usual hold", async () => {
    const bad = await draw(500, "bad", [0, 1000, 5000]);
    expect(bad.answers).toEqual(wanted(["down", "down", "ok"]));
    expect(bad.asks).toEqual([1, 1, 2]);
    const sister = await draw(503, "bad", [0, 1000, 5000]);
    expect(sister.answers).toEqual(bad.answers);
    expect(sister.asks).toEqual(bad.asks);
  });
});