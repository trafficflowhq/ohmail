/** @vitest-environment jsdom */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { YearView } from "../../src/year/index.js";
import { actLog, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

let once: Record<string, string | null> | undefined;
const descriptions = (): Record<string, string | null> => {
  if (once) return once;
  const container = render(
    <Words>
      <YearView input={rangeInput()} acts={actLog().acts} edge={NO_EDGE} />
    </Words>,
  ).container;
  const nov = container.querySelector("[data-month='2026-11']")!;
  const out: Record<string, string | null> = {};
  for (const b of nov.querySelectorAll("button[aria-label]")) {
    out[b.getAttribute("aria-label")!] = b.getAttribute("aria-description");
  }
  once = out;
  return once;
};

describe("a year day says how many appointments it holds", () => {
  it("a day with two events says so; a day with one says its one", () => {
    const d = descriptions();
    expect(d["Friday 20 November"]).toBe("2 events");
    expect(d["Saturday 21 November"]).toBe("1 event");
  });
  it("a day with nothing carries no description", () => {
    const d = descriptions();
    expect(d["Tuesday 17 November"]).toBeNull();
  });
});
