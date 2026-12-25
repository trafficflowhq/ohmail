/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AgendaView } from "../../src/agenda/index.js";
import { actLog, at, ev, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

afterEach(cleanup);

function row(lang: "en" | "de", state: "off" | "plain", more: object = {}) {
  render(
    <Words lang={lang}>
      <AgendaView
        input={rangeInput({
          events: [
            ev("clay", "Clay", at(2026, 11, 16, 9), at(2026, 11, 16, 10), {
              state,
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

describe("a cancelled row tells a listener which event was cancelled", () => {
  it("names the event, its time, place and people with the cancellation in English", () => {
    row("en", "off");
    expect(screen.getByRole("button", { name: /Clay.*10:00.*Hall.*Team.*cancelled/ })).toBeTruthy();
  });

  it("names them the same way in German", () => {
    row("de", "off");
    expect(screen.getByRole("button", { name: /Clay.*10:00.*Hall.*Team.*abgesagt/ })).toBeTruthy();
  });

  it("says it once when the organizer's letter says it already", () => {
    row("en", "off", { second: "Cancelled by the organizer", letter: { id: "l", cancelled: true } });
    const button = screen.getByRole("button", { name: /Clay/ });
    expect(button.getAttribute("aria-label") ?? button.textContent).toMatch(
      /^(?!.*cancelled.*cancelled).*cancelled/i,
    );
  });

  it("leaves a plain row alone", () => {
    row("en", "plain");
    const button = screen.getByRole("button", { name: /Clay/ });
    expect(button.getAttribute("aria-label")).toBeNull();
    expect(button.textContent).not.toMatch(/cancelled|abgesagt/i);
  });
});
