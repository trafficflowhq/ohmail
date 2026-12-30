import { expect, it } from "vitest";
import { contactRuns } from "../src/contact-runs.js";

const found = (text: string) => contactRuns(text).map(({ kind, text, href }) => [kind, text, href]);

it("calls the whole eight-digit group behind the area code of a landline", () => {
  for (const [written, shown, href] of [
    ["Tel. 030 12345678", "030 12345678", "tel:03012345678"],
    ["Telefon: 040 12345678", "040 12345678", "tel:04012345678"],
    ["Tel. (030) 12345678", "(030) 12345678", "tel:03012345678"],
    ["Tel. 030/12345678", "030/12345678", "tel:03012345678"],
    ["Tel. 0221 12345678", "0221 12345678", "tel:022112345678"],
    ["Tel. 030 123456789", "030 123456789", "tel:030123456789"],
    ["Tel. 0221 1234 5678", "0221 1234 5678", "tel:022112345678"],
  ] as const)
    expect(found(written), written).toEqual([["phone", shown, href]]);
});

it("leaves the same number without a call word as plain text", () => {
  expect(found("030 12345678")).toEqual([]);
});

it("keeps an order or a customer number plain even with a whole group behind the prefix", () => {
  expect(found("Bestellnummer 030 12345678")).toEqual([]);
  expect(found("Kundennummer 0301 123456789")).toEqual([]);
});

it("takes no group too long for a national number", () => {
  expect(found("Tel. 0301 123456789012")).toEqual([]);
  expect(found("Tel. 0301 123456789")).toEqual([]);
  expect(found("Tel. 1234 5678 9012")).toEqual([]);
});

it("keeps the number written whole or split in short groups as it was", () => {
  expect(found("Tel. 03012345678")).toEqual([["phone", "03012345678", "tel:03012345678"]]);
  expect(found("Tel. 030 1234 5678")).toEqual([["phone", "030 1234 5678", "tel:03012345678"]]);
});