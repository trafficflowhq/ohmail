/** @vitest-environment jsdom */
/**
 * TAG SETTLED-EMPTY: once the ground has settled, both empty states — no tag at all and one tag without letters —
 * announce "Nothing tagged" as one status region, and a tag that carries a letter shows no such label.
 */
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { letter } from "../reader/support/mail.js";
import { listSeat } from "../places/list-seat.js";

const MORE = {
  "tag:t1": { id: "t1", accountId: "acct-1", name: "Invoices", hue: "moss", createdAt: "2026-01-01" },
};

beforeEach(() => {
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {}, finished: Promise.resolve() }) as unknown as Animation;
  Element.prototype.scrollIntoView ??= () => undefined;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The settled empty label(s) drawn in the seat, as text. */
function emptyLabels(): HTMLElement[] {
  return Array.from(document.querySelectorAll(".oh-empty-label")).filter(
    (node) => node.textContent === "Nothing tagged",
  ) as HTMLElement[];
}

describe("tags settled with nothing tagged", () => {
  it("no tag at all: one status says nothing is tagged", () => {
    listSeat({ letters: [], more: {}, first: "#/tag" });
    const labels = emptyLabels();
    expect(labels).toHaveLength(1);
    expect(labels[0].getAttribute("role")).toBe("status");
  });

  it("a tag without letters: one status says nothing is tagged", () => {
    listSeat({ letters: [], more: MORE, first: "#/tag/t1" });
    const labels = emptyLabels();
    expect(labels).toHaveLength(1);
    expect(labels[0].getAttribute("role")).toBe("status");
  });

  it("a tag that carries a letter shows no empty label", () => {
    listSeat({ letters: [letter("a", { labels: ["t1"] })], more: MORE, first: "#/tag/t1" });
    expect(emptyLabels()).toHaveLength(0);
  });
});
