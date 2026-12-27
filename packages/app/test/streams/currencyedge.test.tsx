/** @vitest-environment jsdom */
/** A complete total is not repeated by the row when the subject already carries it beside an order number or a year. */
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { letter, mountStream, streamInput, said } from "./world.js";

afterEach(cleanup);

function openRow(container: HTMLElement, id: string): HTMLElement {
  return container.querySelector<HTMLElement>(`.oh-row[data-id='${id}'] .oh-row-open`)!;
}

it("keeps a complete total in the subject out of the spoken words", () => {
  const { view } = mountStream({
    place: "receipts",
    input: streamInput(
      [
        letter("r1", { subject: "Order 42 CHF 96.00", amount: "CHF 96.00" }),
        letter("r2", { subject: "96,00 EUR 2026", amount: "96,00 EUR" }),
      ],
      said(),
    ),
  });
  const firstSpoken = openRow(view.container, "r1").getAttribute("aria-description") ?? "";
  expect(firstSpoken).toMatch(/Press Enter/);
  expect(firstSpoken).not.toMatch(/CHF/);
  const secondSpoken = openRow(view.container, "r2").getAttribute("aria-description") ?? "";
  expect(secondSpoken).toMatch(/Press Enter/);
  expect(secondSpoken).not.toMatch(/EUR/);
});

it("still speaks a total that is only the end figures of a larger one", () => {
  const { view } = mountStream({
    place: "receipts",
    input: streamInput([letter("r3", { subject: "1 296,00 EUR", amount: "296,00 EUR" })], said()),
  });
  const spoken = openRow(view.container, "r3").getAttribute("aria-description") ?? "";
  expect(spoken.match(/296,00 EUR/g)).toHaveLength(1);
});
