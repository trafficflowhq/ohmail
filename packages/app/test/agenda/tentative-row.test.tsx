/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgendaView } from "../../src/agenda/index.js";
import { eventRowLabel } from "../../src/calendar/row-stop.js";
import type { ViewEvent } from "@ohmail/app-logic/calendar";
import { actLog, date, ev, FIRST_REACH, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

vi.mock("../../src/calendar/patterns.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/calendar/patterns.js")>();
  return { ...actual, useMailPatterns: () => true };
});

afterEach(cleanup);

const lunch = ev("l", "Lunch", date(2026, 11, 12), date(2026, 11, 13), {
  state: "maybe",
  second: "Studio",
});

const view = (events: ViewEvent[], open: string | null) => (
  <Words>
    <AgendaView
      input={rangeInput({ events, open })}
      acts={actLog().acts}
      edge={NO_EDGE}
      from="2026-11-11"
      {...FIRST_REACH}
    />
  </Words>
);

const translator = ((key: string) => (key === "edit.maybe" ? "maybe" : key)) as Parameters<
  typeof eventRowLabel
>[2];

describe("a tentative meeting is heard in the list", () => {
  it("names the tentative meeting in the agenda button", () => {
    render(view([lunch], null));
    expect(screen.getByRole("button", { name: "Lunch · all day · Studio · maybe" })).toBeTruthy();
  });
  it("names the tentative state beside title, words and place", () => {
    expect(eventRowLabel(lunch, "12:00", translator, false)).toBe("Lunch · 12:00 · Studio · maybe");
  });
  it("stays unnamed when nothing extra is heard", () => {
    const plain = { ...lunch, state: "plain" } as ViewEvent;
    expect(eventRowLabel(plain, "12:00", translator, true)).toBeUndefined();
  });
});
