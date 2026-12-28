/** @vitest-environment jsdom */
/** The news row and the receipts row announce the clip beside the keyboard hint. */
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { letter, mountStream, streamInput, said } from "./world.js";

afterEach(cleanup);

function openRow(container: HTMLElement, id: string): HTMLElement {
  return container.querySelector<HTMLElement>(`.oh-row[data-id='${id}'] .oh-row-open`)!;
}

/** The two places a screen reader finds the row's description: the attribute and the hidden node it names. */
function descriptionPaths(button: HTMLElement, doc: Document): string[] {
  const spoken = button.getAttribute("aria-description") ?? "";
  const saidId = button.getAttribute("aria-describedby");
  const hidden = saidId ? (doc.getElementById(saidId)?.getAttribute("aria-label") ?? "") : "";
  return [spoken, hidden];
}

function count(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("a row with an attachment", () => {
  it.each(["news", "receipts"] as const)("announces the clip in the %s row's description", (place) => {
    const { view } = mountStream({
      place,
      input: streamInput(
        [letter("r", { subject: "Order", amount: "CHF 96.00", unread: true, hasAttachments: true })],
        said(),
      ),
    });
    const button = openRow(view.container, "r");
    const paths = descriptionPaths(button, view.container.ownerDocument);
    for (const path of paths) {
      expect(count(path, "Has an attachment")).toBe(1);
      expect(path).toMatch(/Press Enter/);
    }
    if (place === "receipts") {
      expect(paths[0]).toMatch(/CHF 96\.00/);
    } else {
      for (const path of paths) expect(path).not.toMatch(/CHF 96\.00/);
    }
  });
});

it("says nothing of a clip the row does not have", () => {
  const { view } = mountStream({
    place: "receipts",
    input: streamInput([letter("r", { subject: "Order", amount: "CHF 96.00", unread: true })], said()),
  });
  const paths = descriptionPaths(openRow(view.container, "r"), view.container.ownerDocument);
  for (const path of paths) {
    expect(path).not.toMatch(/Has an attachment/);
  }
});
