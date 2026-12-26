/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgendaView } from "../../src/agenda/index.js";
import { actLog, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

describe("the phone agenda grid names its month", () => {
  it("names the grid by the month of the picked day", () => {
    const { rerender } = render(
      <Words lang="de">
        <AgendaView
          input={rangeInput({ device: "phone" })}
          acts={actLog().acts}
          edge={NO_EDGE}
          {...FIRST_REACH}
        />
      </Words>,
    );
    expect(screen.getByRole("grid", { name: "November" })).toBeTruthy();
    rerender(
      <Words lang="de">
        <AgendaView
          input={rangeInput({ device: "phone", anchor: "2027-11-16", today: "2026-11-16" })}
          acts={actLog().acts}
          edge={NO_EDGE}
          {...FIRST_REACH}
        />
      </Words>,
    );
    expect(screen.getByRole("grid", { name: "November 2027" })).toBeTruthy();
  });

  it("still picks the day it is pressed on", () => {
    const { acts, said } = actLog();
    render(
      <Words lang="de">
        <AgendaView input={rangeInput({ device: "phone" })} acts={acts} edge={NO_EDGE} {...FIRST_REACH} />
      </Words>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Freitag, 20. November" }));
    expect(said).toEqual(["pick 2026-11-20"]);
  });
});
