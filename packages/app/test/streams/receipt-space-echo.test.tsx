/** @vitest-environment jsdom */
/** A total already in the subject, in whatever space, is not spoken twice by the receipts row. */
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { letter, mountStream, streamInput, said } from "./world.js";

afterEach(cleanup);

function openRow(container: HTMLElement, id: string): HTMLElement {
  return container.querySelector<HTMLElement>(`.oh-row[data-id='${id}'] .oh-row-open`)!;
}

it("keeps a total the subject already carries in another space out of the spoken words", () => {
  const { view } = mountStream({
    place: "receipts",
    input: streamInput(
      [
        letter("r1", { subject: "Order CHF\u00a096.00", amount: "CHF 96.00" }),
        letter("r2", { subject: "Rechnung EUR 1\u202f234,50", amount: "EUR 1 234,50" }),
      ],
      said(),
    ),
  });
  const first = openRow(view.container, "r1");
  const firstSpoken = first.getAttribute("aria-description") ?? "";
  expect(firstSpoken).toMatch(/Press Enter/);
  expect(firstSpoken).not.toMatch(/CHF/);
  expect(view.container.querySelector(".oh-row-amount")?.textContent).toBe("CHF 96.00");
  const second = openRow(view.container, "r2");
  const secondSpoken = second.getAttribute("aria-description") ?? "";
  expect(secondSpoken).toMatch(/Press Enter/);
  expect(secondSpoken).not.toMatch(/EUR/);
});

it("still speaks a total the subject does not carry, once", () => {
  const { view } = mountStream({
    place: "receipts",
    input: streamInput([letter("r3", { subject: "Order CHF 95.00", amount: "CHF 96.00" })], said()),
  });
  const spoken = openRow(view.container, "r3").getAttribute("aria-description") ?? "";
  expect(spoken).toMatch(/Press Enter/);
  expect(spoken.match(/CHF 96\.00/g)).toHaveLength(1);
});

it("speaks a total the subject only begins like", () => {
  const { view } = mountStream({
    place: "receipts",
    input: streamInput([letter("r4", { subject: "Order CHF\u00a0120.00", amount: "CHF 12" })], said()),
  });
  const spoken = openRow(view.container, "r4").getAttribute("aria-description") ?? "";
  expect(spoken).toMatch(/CHF 12/);
});
