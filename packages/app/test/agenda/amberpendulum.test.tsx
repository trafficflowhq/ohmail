/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgendaView } from "../../src/agenda/index.js";
import { actLog, ev, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

const moment = (iso: string) => ({ kind: "instant" as const, epochMs: Date.parse(`${iso}Z`) });

function row(start: string, end: string, more: object = {}) {
  render(
    <Words lang="en">
      <AgendaView
        input={rangeInput({
          events: [ev("clay", "Clay", moment(start), moment(end), { ...more })],
          anchor: "2026-10-25",
          today: "2026-10-25",
          nowMinute: 60,
        })}
        acts={actLog().acts}
        edge={NO_EDGE}
        {...FIRST_REACH}
      />
    </Words>,
  );
}

describe("a meeting across the night the clocks go back", () => {
  it("names its length when the end shows the start's own hour", () => {
    row("2026-10-25T00:30", "2026-10-25T01:30");
    const button = screen.getByRole("button", { name: /Clay.*02:30.*1 hour/ });
    expect(button.querySelector("time")?.textContent).toBe("02:30");
  });

  it("says the cancelled meeting's length before its place and the cancellation", () => {
    row("2026-10-25T00:30", "2026-10-25T01:15", { state: "off", second: "Hall" });
    expect(
      screen.getByRole("button", { name: /Clay.*02:30–02:15.*45 minutes.*Hall.*cancelled/ }),
    ).toBeTruthy();
  });

  it("leaves a meeting that does not cross the change alone", () => {
    row("2026-10-25T00:30", "2026-10-25T00:45");
    const button = screen.getByRole("button", { name: /Clay.*02:30–02:45/ });
    expect(button.getAttribute("aria-label")).toBeNull();
    expect(button.textContent).not.toMatch(/hour|minutes/);
  });
});
