/** @vitest-environment jsdom */
/** When the subject spells a currency in another case, the row still keeps the total out of the spoken words. */
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { letter, mountStream, streamInput, said } from "./world.js";

afterEach(cleanup);

function openRow(container: HTMLElement, id: string): HTMLElement {
  return container.querySelector<HTMLElement>(`.oh-row[data-id='${id}'] .oh-row-open`)!;
}

it("keeps a total in the subject out of the spoken words when its case differs", () => {
  const { view } = mountStream({
    place: "receipts",
    input: streamInput(
      [
        letter("s1", { subject: "Order CHF 96.00", amount: "chf 96.00" }),
        letter("s2", { subject: "96,00 eur", amount: "96,00 EUR" }),
      ],
      said(),
    ),
  });
  const firstSpoken = openRow(view.container, "s1").getAttribute("aria-description") ?? "";
  expect(firstSpoken).toMatch(/Press Enter/);
  expect(firstSpoken).not.toMatch(/chf/i);
  const secondSpoken = openRow(view.container, "s2").getAttribute("aria-description") ?? "";
  expect(secondSpoken).toMatch(/Press Enter/);
  expect(secondSpoken).not.toMatch(/eur/i);
});

it("still speaks a total that is only the end figures of a larger one", () => {
  const { view } = mountStream({
    place: "receipts",
    input: streamInput([letter("s3", { subject: "1 296,00 EUR", amount: "296,00 EUR" })], said()),
  });
  const spoken = openRow(view.container, "s3").getAttribute("aria-description") ?? "";
  expect(spoken.match(/296,00 EUR/g)).toHaveLength(1);
});
