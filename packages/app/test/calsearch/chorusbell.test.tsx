/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clockTime } from "@ohmail/app-logic/calendar";
import { SearchView } from "../../src/calsearch/index.js";
import { actLog, at, ev, rangeInput, Words } from "../support/range-world.js";

/* The listing exists while the patterns are on; the cases switch it to see the row either way. */
const patterns = vi.hoisted(() => ({ on: true }));
vi.mock("../../src/calendar/patterns.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calendar/patterns.js")>()),
  useMailPatterns: () => patterns.on,
}));

afterEach(() => {
  cleanup();
  patterns.on = true;
});

function search(input: ReturnType<typeof rangeInput>) {
  render(
    <Words lang="en">
      <SearchView input={input} acts={actLog().acts} query="Workshop" onQuery={() => undefined} held={null} />
    </Words>,
  );
}

const cancelled = ev("one", "Workshop", at(2026, 11, 20, 9), at(2026, 11, 20, 10), {
  state: "off",
  second: "Hall",
  people: ["Team"],
});

describe("Search, the row's name without a letter", () => {
  it("a cancelled hit names cancellation, place, people and time once, listing on or off", () => {
    const from = clockTime(9 * 60, "en");
    patterns.on = true;
    search(rangeInput({ events: [cancelled] }));
    const listed = screen.getByRole("button", { name: /Workshop/ }).getAttribute("aria-label") ?? "";
    expect(listed).toContain("cancelled");
    expect(listed).toContain("Hall");
    expect(listed).toContain("Team");
    expect(listed.split(from).length - 1).toBe(1);
    cleanup();
    patterns.on = false;
    search(rangeInput({ events: [cancelled] }));
    const unlisted = screen.getByRole("button", { name: /Workshop/ }).getAttribute("aria-label") ?? "";
    expect(unlisted).toContain("cancelled");
    expect(unlisted).toContain("Hall");
    expect(unlisted).toContain("Team");
    expect(unlisted.split(from).length - 1).toBe(1);
  });

  it("an unlisted waiting row asks to answer; a listed one leaves it to the description", () => {
    const waiting = ev("two", "Workshop", at(2026, 11, 20, 9), at(2026, 11, 20, 10), { waits: true });
    patterns.on = false;
    search(rangeInput({ events: [waiting] }));
    const unlisted = screen.getByRole("button", { name: /Workshop/ });
    expect(unlisted.getAttribute("aria-label")).toContain("to answer");
    cleanup();
    patterns.on = true;
    search(rangeInput({ events: [waiting] }));
    const listed = screen.getByRole("button", { name: /Workshop/ });
    expect(listed.getAttribute("aria-label")).toBeNull();
    expect(listed.getAttribute("aria-description")).toBe("to answer");
  });
});
