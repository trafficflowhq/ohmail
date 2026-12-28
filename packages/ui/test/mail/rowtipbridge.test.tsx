/** @vitest-environment jsdom */
/**
 * READERS THAT USE DESCRIBED-BY HEAR THE TIPS TOO: the hidden words a description points at must exist for every
 * described button, carry the full tip themselves, and match the aria-description those readers do take.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RowVerbs } from "../../src/mail/Lists/RowVerbs.js";
import type { RowPlaceVerb, RowTurn } from "../../src/mail/Lists/Row.js";

afterEach(cleanup);

const places: readonly RowPlaceVerb[] = [
  { id: "p", icon: "folder", label: "File", tip: "File this message", onPress: () => {} },
];

const turn = (tip: string): RowTurn => ({
  label: "Done",
  tip,
  icon: "check",
  onPress: vi.fn(),
});

/** The described words of a button: a distinct hidden node holding the very tip, matching the description. */
const spokenWords = (button: HTMLElement, tip: string, otherId: string | null): string => {
  const id = button.getAttribute("aria-describedby");
  expect(id).toBeTruthy();
  expect(id).not.toBe(otherId);
  const node = document.getElementById(id!);
  expect(node).not.toBeNull();
  expect(node!.hidden).toBe(true);
  expect(node!.textContent).toBe(tip);
  expect(button.getAttribute("aria-description")).toBe(tip);
  return id!;
};

describe("the verbs' tips reach every reader", () => {
  it("File and Done each link to their own hidden words with the full tip", () => {
    const tip = "Mark this conversation done (three unread)";
    render(<RowVerbs places={places} turn={turn(tip)} />);
    const filing = screen.getByRole("button", { name: "File" });
    const done = screen.getByRole("button", { name: "Done" });
    const doneId = spokenWords(done, tip, null);
    spokenWords(filing, "File this message", doneId);
  });

  it("a tip equal to the label links nothing, and the filing button keeps its words", () => {
    render(<RowVerbs places={places} turn={turn("Done")} />);
    const done = screen.getByRole("button", { name: "Done" });
    expect(done.hasAttribute("aria-description")).toBe(false);
    expect(done.hasAttribute("aria-describedby")).toBe(false);
    expect(done.getAttribute("data-tip")).toBe("Done");
    const filing = screen.getByRole("button", { name: "File" });
    expect(filing.getAttribute("data-tip")).toBe("File this message");
    spokenWords(filing, "File this message", null);
  });
});
