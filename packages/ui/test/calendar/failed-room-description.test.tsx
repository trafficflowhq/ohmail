/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EventChip } from "../../src/calendar/Grids/EventChip.js";

afterEach(cleanup);

const timeEdges = { start: "Start", end: "End" };
const failedName = "Clinic, 12:00 to 12:15, Not saved";

const chip = (label: string, height: number) => (
  <EventChip
    size="block"
    tone={null}
    title="Clinic"
    label={label}
    second="East"
    status={{ text: "Not saved", failed: true }}
    place={{ top: 0, height }}
    timeEdges={timeEdges}
    onResizeKey={() => undefined}
  />
);

describe("the room stays told when the save failure is in the name", () => {
  it("describes East on the chip and both edges at 22 and 60 px", () => {
    const { rerender } = render(chip(failedName, 22));
    for (const name of [failedName, `Start ${failedName}`, `End ${failedName}`]) {
      expect(screen.getByRole("button", { name, description: "East" })).toBeTruthy();
    }
    rerender(chip(failedName, 60));
    for (const name of [failedName, `Start ${failedName}`, `End ${failedName}`]) {
      expect(screen.getByRole("button", { name, description: "East" })).toBeTruthy();
    }
    expect(document.querySelector(".oh-ev-p")?.textContent).toBe("Not saved");
  });

  it("speaks Not saved once the name keeps only the hours", () => {
    const quiet = "Clinic, 12:00 to 12:15";
    render(chip(quiet, 60));
    for (const name of [quiet, `Start ${quiet}`, `End ${quiet}`]) {
      expect(screen.getByRole("button", { name, description: "Not saved" })).toBeTruthy();
    }
  });
});
