/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PickedDay } from "../../src/month/MonthDayAgenda.js";
import { actLog, at, ev, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

/** Renders the picked day with one event called Clay and returns its button. */
function shown(more: Partial<Parameters<typeof ev>[4]>) {
  const { acts } = actLog();
  const clay = ev("clay", "Clay", at(2026, 11, 16, 9), at(2026, 11, 16, 10), more);
  render(
    <Words>
      <PickedDay input={rangeInput({ device: "phone", events: [clay] })} acts={acts} />
    </Words>,
  );
  return screen.getByRole("button", { name: (name) => name.includes("Clay") });
}

const FAILED = { failed: true, mark: "warn" as const, text: "Not saved" };

describe("an unsaved appointment under the phone month", () => {
  it("a failed save speaks its warning in the row's name", () => {
    const row = shown({ second: "Hall", people: ["Team"], status: FAILED });
    const name = row.getAttribute("aria-label") ?? "";
    expect(name).toContain("Clay");
    expect(name).toContain("Hall");
    expect(name).toContain("Team");
    expect(name.match(/Not saved/g)).toHaveLength(1);
  });

  it("a waiting event with a failed save speaks both", () => {
    const waiting = shown({ waits: true, status: FAILED });
    const name = waiting.getAttribute("aria-label") ?? "";
    expect(name).toContain("to answer");
    expect(name).toContain("Not saved");
  });

  it("a plain settled event still carries no spoken label and no warning", () => {
    const row = shown({ waits: false, status: null });
    expect(row.getAttribute("aria-label")).toBeNull();
    expect(document.querySelector("[data-save='warn']")).toBeNull();
  });
});
