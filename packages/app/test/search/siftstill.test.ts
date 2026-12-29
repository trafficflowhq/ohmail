/** An unanswered search must keep the busy line while the device is still reading. */
import { describe, expect, it } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { saidOf } from "../../src/search/verdict-words.js";

/** Echo the key back, so the test reads the chosen key rather than a translation. */
const echo = ((key: string) => key) as never;

/** A partial model: only the fields saidOf reads, with no store bound and no store progress. */
function model(indexing: boolean, refused: boolean, found: number): SearchListModel {
  return {
    verdict: { kind: "unanswered", refused },
    indexing,
    storeIndexing: null,
    bounded: null,
    found,
  } as unknown as SearchListModel;
}

describe("an unanswered search while the device still reads", () => {
  it("keeps the busy line before the warning, for refused and for silent", () => {
    expect(saidOf(model(true, false, 0), echo, "en")).toEqual({
      count: "0",
      lines: [
        { say: "saidReading", busy: true },
        { say: "scopeUnansweredAlone", warn: true, again: true },
      ],
    });
    expect(saidOf(model(true, true, 0), echo, "en")).toEqual({
      count: "0",
      lines: [
        { say: "saidReading", busy: true },
        { say: "scopeFailedAlone", warn: true, again: true },
      ],
    });
  });

  it("names the device hits alone once the device has finished reading", () => {
    expect(saidOf(model(false, false, 1), echo, "en")).toEqual({
      count: "1",
      lines: [{ say: "scopeUnanswered", warn: true, again: true }],
    });
  });
});
