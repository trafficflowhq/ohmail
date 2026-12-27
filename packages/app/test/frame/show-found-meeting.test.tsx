/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Frame } from "../../src/frame/Frame.js";
import { useFrame } from "../../src/frame/commands.js";
import type { PaneProps, PlaceEntry } from "../../src/frame/contract.js";
import { calendar as emptyCalendar } from "../../src/calendar/entry.js";
import { TextProvider } from "../../src/text/index.js";
import { fakeHost, NO_ENGINE } from "../support/fake-host.js";
import { fakeAddress } from "../support/fake-window.js";
import { FRAME_WORDS } from "../support/frame-words.js";

function Wide({ route }: PaneProps) {
  const { commands } = useFrame();
  return (
    <div>
      <p>wide at {route.place}</p>
      <button
        type="button"
        onClick={() => commands.event({ event: "ev-9", occurrence: "20261220T090000", day: "2026-12-20" })}
      >
        Show the event
      </button>
    </div>
  );
}
const wideAt = (id: PlaceEntry["id"]): PlaceEntry => ({
  id,
  body: id,
  rail: null,
  panes: { kind: "wide", Wide },
});
const theCalendar = {
  ...emptyCalendar,
  places: { ...emptyCalendar.places, day: wideAt("day"), frommail: wideAt("frommail") },
};

function mountAt(start: string) {
  const address = fakeAddress(start);
  const made = fakeHost({
    engine: NO_ENGINE,
    service: "self",
    scope: "acct-1",
    products: "both",
    calendar: theCalendar,
    places: { ohbox: wideAt("ohbox") },
    address,
  });
  render(
    <TextProvider locale="en" messages={FRAME_WORDS.en} timeZone="Europe/Zurich">
      <Frame host={made.host} />
    </TextProvider>,
  );
  return { address };
}

beforeEach(() => {
  sessionStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("show the event found in a letter", () => {
  const tail = "e/ev-9%4020261220T090000";

  it("stays out of the suggestion's id when the press comes from the list", () => {
    const { address } = mountAt("#/cal/day/2026-12-10");
    act(() => address.visit("#/cal/from-mail"));
    fireEvent.click(screen.getByRole("button", { name: "Show the event" }));
    expect(address.writes.at(-1)).toEqual({ next: `#/cal/day/2026-12-20/${tail}`, how: "push" });
  });

  it("finds the calendar view again when the list was left for the mailbox", () => {
    const { address } = mountAt("#/cal/day/2026-12-10");
    act(() => address.visit("#/cal/from-mail"));
    act(() => address.visit("#/ohbox"));
    fireEvent.click(screen.getByRole("button", { name: "Show the event" }));
    expect(address.writes.at(-1)).toEqual({ next: `#/cal/day/2026-12-20/${tail}`, how: "push" });
  });

  it("on a day view still pushes the meeting under the day it stands at", () => {
    const { address } = mountAt("#/cal/day/2026-12-10");
    fireEvent.click(screen.getByRole("button", { name: "Show the event" }));
    expect(address.writes.at(-1)).toEqual({ next: `#/cal/day/2026-12-10/${tail}`, how: "push" });
  });
});
