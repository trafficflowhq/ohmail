/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgendaView } from "../../src/agenda/index.js";
import { MonthView } from "../../src/month/index.js";
import { actLog, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

/** The hidden words a day button's aria-describedby points at, or null when it names nothing. */
function dayWords(name: string): string | null {
  const grid = screen.getByRole("grid", { name: /November/ });
  const button = within(grid).getByRole("button", { name });
  const id = button.getAttribute("aria-describedby");
  return id === null ? null : (document.getElementById(id)?.textContent ?? null);
}

describe("the phone months hear what their days hold", () => {
  it("the agenda's month says the count over Friday and Saturday", () => {
    render(
      <Words>
        <AgendaView
          input={rangeInput({ device: "phone" })}
          acts={actLog().acts}
          edge={NO_EDGE}
          {...FIRST_REACH}
        />
      </Words>,
    );
    expect(dayWords("Friday 20 November")).toBe("2 events");
    expect(dayWords("Saturday 21 November")).toBe("1 event");
    expect(dayWords("Thursday 19 November")).toBeNull();
  });

  it("the month with a picked day says the count over Friday and Saturday", () => {
    render(
      <Words>
        <MonthView
          input={rangeInput({ device: "phone" })}
          acts={actLog().acts}
          edge={NO_EDGE}
          pickedDay="2026-11-18"
        />
      </Words>,
    );
    expect(dayWords("Friday 20 November")).toBe("2 events");
    expect(dayWords("Saturday 21 November")).toBe("1 event");
    expect(dayWords("Thursday 19 November")).toBeNull();
  });
});
