/** @vitest-environment jsdom */
/**
 * A tag's name and its count are said once: the rail button's name carries them ("Work 3"), and the whole sentence
 * is the pointer's tip alone, never a second thing said beside the name.
 */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { letter } from "../reader/support/mail.js";
import { listSeat } from "../places/list-seat.js";

const MORE = {
  "tag:t1": { id: "t1", accountId: "acct-1", name: "Work", hue: "moss", createdAt: "2026-01-01" },
};
const LETTERS = [
  letter("a", { labels: ["t1"] }),
  letter("b", { labels: ["t1"] }),
  letter("c", { labels: ["t1"] }),
];

const places = () => within(screen.getByRole("navigation", { name: "Places" }));

function openTagsGroup(rail: ReturnType<typeof places>) {
  const fold = rail.getByRole("button", { name: "Tags" });
  if (fold.getAttribute("aria-expanded") === "false") fireEvent.click(fold);
}

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
});

describe("a tag's name and count are said once", () => {
  it("three tagged letters give the name with the count, and the sentence only as the tip", () => {
    listSeat({ letters: LETTERS, more: MORE, first: "#/tag" });
    const rail = places();
    openTagsGroup(rail);
    const entry = rail.getByRole("button", { name: "Work 3", description: "" });
    expect(entry.getAttribute("data-tip")).toBe("Work: 3 messages");
  });

  it("with no tagged letter the entry says its name alone, and the tip is the name too", () => {
    listSeat({ letters: [letter("a")], more: MORE, first: "#/tag" });
    const rail = places();
    openTagsGroup(rail);
    const entry = rail.getByRole("button", { name: "Work", description: "" });
    expect(entry.getAttribute("data-tip")).toBe("Work");
  });
});
