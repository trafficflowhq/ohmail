/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createThreadRead, type ThreadPanel, type ThreadView } from "@ohmail/client-engine";
import { threadReadTime } from "../../src/reading/reader-seen.js";

/**
 * THE DWELL FOLLOWS THE MONOTONIC CLOCK: a one-hour jump of the wall clock, forward or back, must not
 * read a message early nor stretch its dwell. `Date.now` and `performance.now` are spied with separate
 * variables; the test moves them by hand.
 */

const PANEL: ThreadPanel = {
  id: "m",
  ready: true,
  height: 100,
  first: { top: 0, bottom: 10 },
  lead: { top: 10, bottom: 60 },
  end: null,
};
const VIEW: ThreadView = { top: 0, bottom: 100 };
const UNREAD = new Set(["m"]);

let wall: number;
let mono: number;

beforeEach(() => {
  wall = 10000000;
  mono = 1000;
  vi.spyOn(Date, "now").mockImplementation(() => wall);
  vi.spyOn(performance, "now").mockImplementation(() => mono);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("the reading dwell against a changed system clock", () => {
  it("reads nothing while the visit has just been entered", () => {
    const record = createThreadRead();
    record.enter(threadReadTime.now());
    expect(record.observe([PANEL], VIEW, UNREAD, threadReadTime.now())).toEqual([]);
  });

  it.each([
    ["a one-hour advance", 3600000],
    ["a one-hour setback", -3600000],
    ["an unchanged clock", 0],
  ])("keeps the dwell over %s", (_name, offset) => {
    const record = createThreadRead();
    record.enter(threadReadTime.now());
    expect(record.observe([PANEL], VIEW, UNREAD, threadReadTime.now())).toEqual([]);
    wall += offset + 100;
    mono += 100;
    expect(record.observe([PANEL], VIEW, UNREAD, threadReadTime.now())).toEqual([]);
    wall += 600;
    mono += 600;
    expect(record.observe([PANEL], VIEW, UNREAD, threadReadTime.now())).toEqual(["m"]);
    expect(record.due).toBeNull();
    expect(record.observe([PANEL], VIEW, UNREAD, threadReadTime.now())).toEqual([]);
  });
});
