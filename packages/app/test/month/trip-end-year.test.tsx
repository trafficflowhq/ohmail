/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { dayShort } from "@ohmail/app-logic/calendar";
import { PickedDay } from "../../src/month/MonthDayAgenda.js";
import { actLog, at, ev, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

/** Renders the picked day on 30 December 2026 with one waiting trip and returns its button. */
function shown(end: ReturnType<typeof at>) {
  const { acts } = actLog();
  const trip = ev("trip", "Trip", at(2026, 12, 29, 9), end, { waits: true });
  render(
    <Words lang="en">
      <PickedDay
        input={rangeInput({ device: "phone", anchor: "2026-12-30", today: "2026-12-30", events: [trip] })}
        acts={acts}
      />
    </Words>,
  );
  return screen.getByRole("button", { name: (name) => name.includes("Trip") });
}

describe("the trip end under the phone month picks its year", () => {
  it("an end in the new year says the year in its spoken name", () => {
    const row = shown(at(2027, 1, 3, 9));
    const name = row.getAttribute("aria-label");
    expect(name).toContain(`until ${dayShort("2027-01-03", "en", "2026")}`);
  });

  it("an end in the same year says no year at all", () => {
    const row = shown(at(2026, 12, 31, 9));
    const name = row.getAttribute("aria-label");
    expect(name).toContain("until Thu 31 Dec");
    expect(name).not.toContain("2026");
  });
});
