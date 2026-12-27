import { expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { receiptAmount } from "../../src/stream/words.js";

const asMessage = (text: string): EngineMessage => ({ snippet: text }) as unknown as EngineMessage;

it("reads a German total and a grouped total as one when the digits match", () => {
  expect(receiptAmount(asMessage("Total: EUR 1,234.56\nGesamtbetrag: 1.234,56 EUR"), null)).toBe(
    "EUR 1,234.56",
  );
});

it("reads an ungrouped repetition as one total", () => {
  expect(receiptAmount(asMessage("Total: EUR 1,234.56\nGrand total: 1234.56 EUR"), null)).toBe(
    "EUR 1,234.56",
  );
});

it("shows no total when the cents differ", () => {
  expect(receiptAmount(asMessage("Total: EUR 1,234.56\nGesamtbetrag: 1234.57 EUR"), null)).toBeUndefined();
});
