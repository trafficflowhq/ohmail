import { expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { receiptAmount, saysTotal } from "../../src/stream/words.js";

const asMessage = (text: string): EngineMessage => ({ snippet: text }) as unknown as EngineMessage;

it("shows no total when a spelled and a marked pound line disagree", () => {
  expect(receiptAmount(asMessage("Total: GBP 10.00\nGrand total: £96.00"), null)).toBeUndefined();
});

it("reads one pound said both ways as one total, keeping the first spelling", () => {
  expect(receiptAmount(asMessage("Total: £96.00\nGrand total: GBP 96.00"), null)).toBe("£96.00");
});

it("says the marked and the spelled pound total alike", () => {
  expect(saysTotal("Paid £96.00", "GBP 96.00")).toBe(true);
  expect(saysTotal("Paid £196.00", "GBP 96.00")).toBe(false);
});
