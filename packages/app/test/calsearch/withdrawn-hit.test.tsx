/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SearchView } from "../../src/calsearch/index.js";
import { actLog, at, ev, rangeInput, Words } from "../support/range-world.js";

/* The listing carries the description, so the patterns are on. */
vi.mock("../../src/calendar/patterns.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calendar/patterns.js")>()),
  useMailPatterns: () => true,
}));

afterEach(cleanup);

function search(input: ReturnType<typeof rangeInput>) {
  render(
    <Words lang="en">
      <SearchView input={input} acts={actLog().acts} query="Workshop" onQuery={() => undefined} held={null} />
    </Words>,
  );
}

describe("Search, withdrawn hit", () => {
  it("a cancelled hit says the letter on its second line and does not also ask to answer", () => {
    const base = ev("one", "Workshop", at(2026, 11, 20, 9), at(2026, 11, 20, 10), { waits: true });
    const item = {
      ...base,
      state: "off" as const,
      second: "Cancelled by the organizer",
      letter: { id: "note", cancelled: true, text: "Cancelled by the organizer" },
    };
    search(rangeInput({ events: [item] }));
    const button = screen.getByRole("button", { name: /Workshop/ });
    expect(button.textContent).toContain("Cancelled by the organizer");
    expect(button.getAttribute("aria-description")).toBeNull();
    expect(button.getAttribute("aria-describedby")).toBeNull();
  });
  it("a hit that waits keeps its asking", () => {
    const base = ev("one", "Workshop", at(2026, 11, 20, 9), at(2026, 11, 20, 10), { waits: true });
    search(rangeInput({ events: [base] }));
    const button = screen.getByRole("button", { name: /Workshop/ });
    expect(button.getAttribute("aria-description")).toBe("to answer");
  });
});
