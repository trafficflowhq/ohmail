/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PickedDay } from "../../src/month/MonthDayAgenda.js";
import { actLog, at, ev, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

/** Renders the picked day with one event called Clay and returns its button. */
function shown(lang: "en" | "de", more: Partial<Parameters<typeof ev>[4]>) {
  const { acts } = actLog();
  const clay = ev("clay", "Clay", at(2026, 11, 16, 9), at(2026, 11, 16, 10), more);
  render(
    <Words lang={lang}>
      <PickedDay input={rangeInput({ device: "phone", events: [clay] })} acts={acts} />
    </Words>,
  );
  return screen.getByRole("button", { name: (name) => name.includes("Clay") });
}

describe("the picked day under the phone month", () => {
  it("an event that waits for an answer says so in its spoken name, in both languages", () => {
    for (const lang of ["en", "de"] as const) {
      cleanup();
      const row = shown(lang, { waits: true, second: "Hall", people: ["Team"] });
      const name = row.getAttribute("aria-label");
      expect(name).toContain("10:00");
      expect(name).toContain("Hall");
      expect(name).toContain("Team");
      expect(name).toContain(lang === "en" ? "to answer" : "zu beantworten");
    }
  });

  it("a plain event that waits for nobody needs no spoken label", () => {
    const row = shown("en", { waits: false });
    expect(row.getAttribute("aria-label")).toBeNull();
  });

  it("a cancelled event says only the cancellation, even when it waits", () => {
    for (const lang of ["en", "de"] as const) {
      cleanup();
      const row = shown(lang, { waits: true, state: "off" });
      const name = row.getAttribute("aria-label");
      expect(name).toContain(lang === "en" ? "cancelled" : "abgesagt");
      expect(name).not.toContain(lang === "en" ? "to answer" : "zu beantworten");
    }
  });
});
