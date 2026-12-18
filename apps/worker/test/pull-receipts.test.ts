import { expect, it } from "vitest";
import { beginCheck, finishPull, overduePulls, startPull, type PullState } from "../src/pull-receipts.js";

it("counts a slow receipt once through the next sample, then retires it", () => {
  const mailbox: PullState = {};
  startPull(mailbox, 0);
  expect(overduePulls([mailbox], 14_999)).toBe(0);
  expect(overduePulls([mailbox], 15_000)).toBe(1);
  beginCheck(mailbox);
  finishPull(mailbox, 16_000);
  expect(overduePulls([mailbox], 75_999)).toBe(1);
  expect(overduePulls([mailbox], 76_000)).toBe(0);
});

it("a check cannot answer a newer request or reset an older wait", () => {
  const mailbox: PullState = {};
  startPull(mailbox, 0);
  beginCheck(mailbox);
  startPull(mailbox, 5_000);
  startPull(mailbox, 8_000);
  expect(overduePulls([mailbox], 15_000)).toBe(1);
  finishPull(mailbox, 9_000);
  expect(overduePulls([mailbox], 19_999)).toBe(0);
  expect(overduePulls([mailbox], 20_000)).toBe(1);
});
