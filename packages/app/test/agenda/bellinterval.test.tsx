/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgendaView } from "../../src/agenda/index.js";
import { actLog, ev, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

const moment = (iso: string) => ({ kind: "instant" as const, epochMs: Date.parse(`${iso}Z`) });

function row(day: string, start: string, end: string) {
  render(
    <Words lang="en">
      <AgendaView
        input={rangeInput({
          events: [ev("clay", "Clay", moment(start), moment(end))],
          anchor: day,
          today: day,
          nowMinute: 60,
        })}
        acts={actLog().acts}
        edge={NO_EDGE}
        {...FIRST_REACH}
      />
    </Words>,
  );
}

describe("the actual length when a clock change still leaves a later end", () => {
  it("says the length of a meeting across the autumn change", () => {
    row("2026-10-25", "2026-10-25T00:15", "2026-10-25T02:00");
    const button = screen.getByRole("button", {
      name: /Clay.*02:15–03:00.*\(1 hour, 45 minutes\)/,
    });
    expect(button.querySelector("time")?.textContent).toBe("02:15–03:00");
  });

  it("says the length of a meeting across the spring change", () => {
    row("2026-03-29", "2026-03-29T00:30", "2026-03-29T01:30");
    const button = screen.getByRole("button", {
      name: /Clay.*01:30–03:30.*\(1 hour\)/,
    });
    expect(button.querySelector("time")?.textContent).toBe("01:30–03:30");
  });

  it("leaves a meeting that does not touch the change alone", () => {
    row("2026-10-25", "2026-10-25T00:30", "2026-10-25T00:45");
    const button = screen.getByRole("button", { name: /Clay.*02:30–02:45/ });
    expect(button.getAttribute("aria-label")).toBeNull();
  });
});
