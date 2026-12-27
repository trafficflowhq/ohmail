/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgendaView } from "../../src/agenda/index.js";
import { actLog, at, ev, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

function row(lang: "en" | "de", more: object = {}) {
  render(
    <Words lang={lang}>
      <AgendaView
        input={rangeInput({
          nowMinute: 0,
          events: [
            ev("clay", "Clay", at(2026, 11, 16, 9), at(2026, 11, 16, 10), {
              second: "Hall",
              people: ["Team"],
              ...more,
            }),
          ],
        })}
        acts={actLog().acts}
        edge={NO_EDGE}
        {...FIRST_REACH}
      />
    </Words>,
  );
}

describe("a row waiting for an answer says so in the standard agenda", () => {
  it("names the event, its time, place, people and the answer reminder in English", () => {
    row("en", { state: "plain", waits: true });
    const button = screen.getByRole("button", { name: /Clay.*10:00.*Hall.*Team/ });
    const name = button.getAttribute("aria-label") ?? button.textContent ?? "";
    expect(name.match(/to answer/g)).toHaveLength(1);
  });

  it("names them the same way in German", () => {
    row("de", { state: "plain", waits: true });
    const button = screen.getByRole("button", { name: /Clay.*10:00.*Hall.*Team/ });
    const name = button.getAttribute("aria-label") ?? button.textContent ?? "";
    expect(name.match(/zu beantworten/g)).toHaveLength(1);
  });

  it("leaves a row that waits for nothing alone", () => {
    row("en", { state: "plain", waits: false });
    const button = screen.getByRole("button", { name: /Clay/ });
    expect(button.getAttribute("aria-label")).toBeNull();
    expect(button.textContent).not.toMatch(/to answer|zu beantworten/i);
  });
});
