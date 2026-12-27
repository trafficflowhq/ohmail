import { describe, expect, it } from "vitest";
import { placeRowsOf } from "../src/calendar/place-rows.js";
import { collection, feature } from "./_place-box.js";

/** The same town in two spellings: the umlaut as one character, or as a mark after the u. */
const TOWN = "Zürich";
const MARKED = "Zu\u0308rich";

function town(state: string, lon: number): unknown {
  return feature({ type: "city", name: TOWN, countrycode: "ch", state }, lon, 47);
}

/** Zürich with its canton written each way, then Zürich with the same canton, then Bern. */
function answerOf(firstState: string): unknown {
  return collection(
    town(firstState, 8),
    town("Zürich", 9),
    feature({ type: "city", name: "Bern", countrycode: "ch", state: "Bern" }, 10, 47),
  );
}

describe("a repeated canton stays one row", () => {
  it("keeps the town written once when the canton repeats it in another spelling", () => {
    const rows = placeRowsOf(answerOf(MARKED), 2);
    expect(rows.map((r) => r.first)).toEqual(["Zürich", "Bern"]);
    expect(rows.map((r) => r.second)).toEqual(["", ""]);
    expect(rows.map((r) => r.lon)).toEqual([8, 10]);
  });

  it("yields exactly the same full answer when the canton is in caps", () => {
    const rows = placeRowsOf(answerOf("ZÜRICH"), 2);
    expect(rows.map((r) => [r.first, r.second, r.lon])).toEqual([["Zürich", "", 8], ["Bern", "", 10]]);
  });

  it("keeps the town without the mark as a distinct row", () => {
    const rows = placeRowsOf(answerOf("Zurich"), 2);
    expect(rows.map((r) => [r.first, r.second, r.lon])).toEqual([["Zürich", "Zurich", 8], ["Zürich", "", 9]]);
  });
});