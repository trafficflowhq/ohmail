import { expect, it } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { receiptAmount } from "../../src/stream/words.js";

const asMessage = (snippet = ""): EngineMessage => ({ snippet }) as unknown as EngineMessage;

it("shows no total when an English partial payment stands beside the full total", () => {
  expect(receiptAmount(asMessage(), "Amount paid: EUR 10.00\nTotal amount: EUR 48.90")).toBeUndefined();
});

it("shows no total when a German partial payment stands beside the full total", () => {
  expect(receiptAmount(asMessage(), "Betrag bezahlt: 10,00 €\nGesamt: 48,90 €")).toBeUndefined();
});

it("reads the standalone English total from the snippet alone", () => {
  expect(receiptAmount(asMessage("Total amount: EUR 48.90"), null)).toBe("EUR 48.90");
});

it("reads the standalone German total from the snippet alone", () => {
  expect(receiptAmount(asMessage("Gesamt: 48,90 €"), null)).toBe("48,90 €");
});

it("still skips a subtotal line and shows the total", () => {
  expect(receiptAmount(asMessage(), "Subtotal: EUR 10.00\nTotal: EUR 48.90")).toBe("EUR 48.90");
});
