/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PickedDay } from "../../src/month/MonthDayAgenda.js";
import { actLog, ev, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

/** An instant on the night the Zurich clocks go back; its drawn times start at 02:30 local. */
const instant = (hour: number, minute: number) => ({
  kind: "instant" as const,
  epochMs: Date.UTC(2026, 9, 25, hour, minute),
});

type Time = Parameters<typeof ev>[2];
type More = Partial<Parameters<typeof ev>[4]>;

/** Renders the picked day on 2026-10-25 with one event called Clay, starting 00:30 UTC. */
function shown(end: Time, more: More = {}) {
  const { acts } = actLog();
  const clay = ev("clay", "Clay", instant(0, 30), end, more);
  render(
    <Words lang="en">
      <PickedDay
        input={rangeInput({
          device: "phone",
          zone: "Europe/Zurich",
          anchor: "2026-10-25",
          today: "2026-10-25",
          nowMinute: 60,
          events: [clay],
        })}
        acts={acts}
      />
    </Words>,
  );
  return screen.getByRole("button", { name: (name) => name.includes("Clay") });
}

describe("the picked day under the phone month across the folded night", () => {
  it("names an hour-long meeting's length in its button name, keeping the drawn start", () => {
    const row = shown(instant(1, 30));
    expect(row.getAttribute("aria-label")).toContain("02:30 (1 hour)");
    expect(row.querySelector("time")?.textContent).toBe("02:30");
  });

  it("says a cancelled meeting's length before its place and the cancellation", () => {
    shown(instant(1, 15), { state: "off", second: "Hall" });
    expect(
      screen.getByRole("button", { name: /Clay.*02:30–02:15.*45 minutes.*Hall.*cancelled/ }),
    ).toBeTruthy();
  });

  it("leaves a meeting that does not cross the change alone", () => {
    const row = shown(instant(0, 45));
    expect(row.getAttribute("aria-label")).toBeNull();
    expect(row.textContent).toContain("02:30–02:45");
    expect(row.textContent).not.toMatch(/hour|minutes/);
  });
});
