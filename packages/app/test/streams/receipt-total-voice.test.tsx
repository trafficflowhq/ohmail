/** @vitest-environment jsdom */
/** The receipts row names its total when focus lands on it; the news row does not. */
import { cleanup } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { letter, mountStream, streamInput, said } from "./world.js";

afterEach(cleanup);

function openRow(container: HTMLElement, id: string): HTMLElement {
  return container.querySelector<HTMLElement>(`.oh-row[data-id='${id}'] .oh-row-open`)!;
}

it("speaks the receipt total in the row's description, once, beside the keyboard hint", () => {
  const { view } = mountStream({
    place: "receipts",
    input: streamInput([letter("r", { subject: "Order", amount: "CHF 96.00", unread: true })], said()),
  });
  const button = openRow(view.container, "r");
  const spoken = button.getAttribute("aria-description") ?? "";
  expect(spoken).toMatch(/Press Enter/);
  expect(spoken.match(/CHF 96\.00/g)).toHaveLength(1);
  expect(view.container.querySelector(".oh-row-amount")?.textContent).toBe("CHF 96.00");
  /* The hidden description node the row points at carries the same words, for the readers that read it there. */
  const saidId = button.getAttribute("aria-describedby");
  expect(saidId).toBeTruthy();
  const hidden = view.container.ownerDocument.getElementById(saidId!);
  expect(hidden?.getAttribute("aria-label")).toMatch(/CHF 96\.00/);
});

it("leaves the news row's description without any amount", () => {
  const { view } = mountStream({
    place: "news",
    input: streamInput([letter("r", { subject: "Order", amount: "CHF 96.00", unread: true })], said()),
  });
  const spoken = openRow(view.container, "r").getAttribute("aria-description") ?? "";
  expect(spoken).toMatch(/Press Enter/);
  expect(spoken).not.toMatch(/CHF 96\.00/);
});
