import { expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { receiptAmount } from "../../src/stream/words.js";

const asMessage = (text: string): EngineMessage => ({ snippet: text }) as unknown as EngineMessage;

it("shows no total when a spaced line and a compact line disagree", () => {
  expect(receiptAmount(asMessage("Total: CHF 10.00\nGrand total: CHF96.00"), null)).toBeUndefined();
});

it("reads a compact German total with the currency after the number", () => {
  expect(receiptAmount(asMessage("Gesamtbetrag: 12,50EUR"), null)).toBe("12,50EUR");
});

it("reads a compact currency-last spelling as the same total as the spaced one", () => {
  expect(receiptAmount(asMessage("Total: CHF 96.00\nGrand total: 96.00CHF"), null)).toBe("CHF 96.00");
});

it("keeps a currency with its number on the next line unread", () => {
  expect(receiptAmount(asMessage("Grand total: CHF\n96.00"), null)).toBeUndefined();
});
