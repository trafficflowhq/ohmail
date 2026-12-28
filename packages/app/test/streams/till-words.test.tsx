/** @vitest-environment jsdom */
/** One total is spoken once when the subject and the body spell the same figures in different formats. */
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { letter, mountStream, streamInput, said } from "./world.js";
import { receiptAmount, saysTotal } from "../../src/stream/words.js";

afterEach(cleanup);

function openRow(container: HTMLElement, id: string): HTMLElement {
  return container.querySelector<HTMLElement>(`.oh-row[data-id='${id}'] .oh-row-open`)!;
}

const probes = [
  {
    id: "w1",
    body: "Rechnung 8\nTotal: EUR 1,234.56\nDanke",
    subject: "Rechnung 1.234,56 EUR",
    first: "EUR 1,234.56",
    omit: "EUR",
  },
  {
    id: "w2",
    body: "Order 33\nTotal: CHF 96.00\nDanke",
    subject: "Order CHF96.00",
    first: "CHF 96.00",
    omit: "CHF",
  },
];

it("keeps a total already in the subject out of the spoken words when the figures are spelled differently", () => {
  const derived = probes.map((p) => receiptAmount(letter(p.id, {}), p.body));
  expect(derived).toEqual(probes.map((p) => p.first));
  const { view } = mountStream({
    place: "receipts",
    input: streamInput(
      [
        ...probes.map((p, at) => letter(p.id, { subject: p.subject, amount: derived[at]! })),
        letter("w3", { subject: "1 296,00 EUR", amount: "296,00 EUR" }),
      ],
      said(),
    ),
  });
  for (const p of probes) {
    const spoken = openRow(view.container, p.id).getAttribute("aria-description") ?? "";
    expect(spoken).toMatch(/Press Enter/);
    expect(spoken).not.toMatch(new RegExp(p.omit));
  }
  const control = openRow(view.container, "w3").getAttribute("aria-description") ?? "";
  expect(control).toMatch(/Press Enter/);
  expect(control.match(/296,00 EUR/g)).toHaveLength(1);
});

it("finds the total behind a date that stands right before it", () => {
  expect(saysTotal("Order 27.12 CHF 96.00", "CHF 96.00")).toBe(true);
  expect(saysTotal("Order 27.12 CHF 196.00", "CHF 96.00")).toBe(false);
  expect(saysTotal("Rechnung 1.234,56 EUR", "EUR 234.56")).toBe(false);
});
