import { expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { receiptAmount, saysTotal } from "../../src/stream/words.js";

const asMessage = (text: string): EngineMessage => ({ snippet: text }) as unknown as EngineMessage;

it("shows no total when a letter total and a euro mark one disagree", () => {
  expect(receiptAmount(asMessage(""), "Total: EUR 10.00\nGrand total: 96,00 €")).toBeUndefined();
});

it("reads a euro total written with the mark in front", () => {
  expect(receiptAmount(asMessage(""), "Gesamtbetrag: €96,00")).toBe("€96,00");
});

it("keeps a letter total after the number working", () => {
  expect(receiptAmount(asMessage(""), "Total: CHF 96.00")).toBe("CHF 96.00");
});

it("accepts a euro total in either spelling", () => {
  expect(saysTotal("Paid 96,00 €", "EUR 96.00")).toBe(true);
  expect(saysTotal("€96,00", "EUR 96.00")).toBe(true);
});
