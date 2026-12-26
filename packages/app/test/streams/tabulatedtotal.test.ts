import { expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { receiptAmount } from "../../src/stream/words.js";

const asMessage = (text: string): EngineMessage => ({ snippet: "" }) as unknown as EngineMessage;

it("shows no total when two lines of the same receipt disagree", () => {
  expect(receiptAmount(asMessage(""), "Total: CHF 10.00\nGrand total: CHF\t96.00")).toBeUndefined();
});

it("reads the currency after the number with a tab between", () => {
  expect(receiptAmount(asMessage(""), "Grand total: 96.00\tCHF")).toBe("96.00 CHF");
});

it("never joins an amount across a line break", () => {
  expect(receiptAmount(asMessage(""), "Grand total: CHF\n96.00")).toBeUndefined();
});
