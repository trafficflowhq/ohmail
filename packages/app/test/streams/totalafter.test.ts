import { expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { receiptAmount } from "../../src/stream/words.js";

const asMessage = (text: string): EngineMessage => ({ snippet: text }) as unknown as EngineMessage;

it("shows no total when a currency-first and a currency-last line disagree", () => {
  expect(receiptAmount(asMessage("Total: CHF 10.00\nGrand total: 96.00 CHF"), null)).toBeUndefined();
});

it("reads a German total with the currency after the number", () => {
  expect(receiptAmount(asMessage("Gesamtbetrag: 1\u202f234,56 EUR"), null)).toBe("1 234,56 EUR");
});

it("keeps the plain total paid line working", () => {
  expect(receiptAmount(asMessage("Total paid: CHF 96.00"), null)).toBe("CHF 96.00");
});

it("reads one amount said both ways as one total", () => {
  expect(receiptAmount(asMessage("Total: CHF 96.00\nGrand total: 96.00 CHF"), null)).toBe("CHF 96.00");
  expect(receiptAmount(asMessage("Total: CHF 96.00\nGrand total: 96.00 EUR"), null)).toBeUndefined();
});

it("reads a line of nothing but spaces after its label at once", () => {
  const start = performance.now();
  for (const line of [
    `Total${" ".repeat(100_000)}X`,
    `Total:${" ".repeat(100_000)}X`,
    `${" ".repeat(100_000)}X`,
  ])
    expect(receiptAmount(asMessage(""), line)).toBeUndefined();
  expect(performance.now() - start).toBeLessThan(1_000);
});
