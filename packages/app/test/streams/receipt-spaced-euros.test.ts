import { expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { receiptAmount } from "../../src/stream/words.js";

const asMessage = (text: string): EngineMessage => ({ snippet: text }) as unknown as EngineMessage;

it("reads a total with a narrow space after the currency", () => {
  expect(receiptAmount(asMessage("Total: EUR\u202f1234,56"), null)).toBe("EUR 1234,56");
});

it("reads a total grouped with a narrow space or a plain space", () => {
  expect(receiptAmount(asMessage("Total: EUR 1\u202f234,56"), null)).toBe("EUR 1 234,56");
  expect(receiptAmount(asMessage("Total: EUR 1\u00a0234,56"), null)).toBe("EUR 1 234,56");
});

it("shows no total when two lines disagree", () => {
  expect(receiptAmount(asMessage("Total: EUR 12,00\nTotal: EUR 13,00"), null)).toBeUndefined();
});

it("keeps the plain total paid line working", () => {
  expect(receiptAmount(asMessage("Total paid: CHF 96.00"), null)).toBe("CHF 96.00");
});
