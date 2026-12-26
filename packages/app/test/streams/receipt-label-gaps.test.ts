import { expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { receiptAmount } from "../../src/stream/words.js";

const asMessage = (text: string): EngineMessage => ({ snippet: text }) as unknown as EngineMessage;

it("shows no total when the grand total hides behind a narrow space before the colon", () => {
  expect(receiptAmount(asMessage("Total: CHF 10.00\nGrand total\u00a0: CHF 96.00"), null)).toBeUndefined();
});

it("reads a total whose label carries a narrow space inside the words", () => {
  expect(receiptAmount(asMessage("Amount\u202fpaid: EUR 30,00"), null)).toBe("EUR 30,00");
});

it("keeps the plain total paid line working", () => {
  expect(receiptAmount(asMessage("Total paid: CHF 96.00"), null)).toBe("CHF 96.00");
});
