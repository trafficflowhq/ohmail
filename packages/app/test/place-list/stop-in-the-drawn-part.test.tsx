/** @vitest-environment jsdom */
/** A long list draws a part of its rows: its Tab stop is always one of them, and follows when that part moves on. */
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const part = vi.hoisted(() => ({ start: 0, end: 10 }));
vi.mock("@ohmail/app-logic/lists", () => ({
  useListWindow: () => ({ ...part, padTop: 0, padBottom: 0 }),
}));

const { WindowRows } = await import("../../src/place-list/WindowRows.js");
const { OneStop } = await import("../../src/place-list/list-stop.js");

afterEach(cleanup);

const LETTERS = Array.from({ length: 40 }, (_, index) => `letter ${index}`);

function rows(cursor: string | null, items: readonly string[] = LETTERS, heading?: string) {
  return (
    <WindowRows
      items={items}
      label="Trash"
      scroller={{ current: null }}
      cursor={cursor}
      idOf={(item) => item}
      noStop={(item) => item === heading}
    >
      {(item, _index, _place, stop) => (
        <button key={item} type="button" data-stop={stop}>
          {item}
        </button>
      )}
    </WindowRows>
  );
}
const stops = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-stop="true"]')].map((row) => row.textContent);

it("the stop is a drawn row, whichever part is drawn", () => {
  Object.assign(part, { start: 0, end: 10 });
  const { container, rerender } = render(rows(null));
  expect(stops(container)).toEqual(["letter 0"]);
  Object.assign(part, { start: 5, end: 15 });
  rerender(rows(null));
  expect(stops(container)).toEqual(["letter 5"]);
  Object.assign(part, { start: 3, end: 13 });
  rerender(rows(null));
  expect(stops(container)).toEqual(["letter 5"]);
});

it("one of two sections has the stop: the open letter's, else the one that had it, else the first that draws a row", () => {
  Object.assign(part, { start: 0, end: 10 });
  const two = (cursor: string | null, upper: readonly string[] = ["cedar", "birch"]) => (
    <OneStop>
      {rows(cursor, upper)}
      {rows(cursor, ["maple", "birch"])}
    </OneStop>
  );
  const { container, rerender } = render(two(null));
  expect(stops(container)).toEqual(["cedar"]);
  rerender(two("maple"));
  expect(stops(container)).toEqual(["maple"]);
  rerender(two(null));
  expect(stops(container), "closing the letter leaves it where it was").toEqual(["maple"]);
  rerender(two("birch"));
  expect(stops(container), "a letter standing in both sections is one stop").toEqual(["birch"]);
  rerender(two("scrolled away", []));
  expect(stops(container), "the upper section draws nothing").toHaveLength(1);
});

it("the open letter that is not drawn leaves the stop on a drawn row", () => {
  Object.assign(part, { start: 0, end: 10 });
  const { container, rerender } = render(rows("letter 4"));
  expect(stops(container)).toEqual(["letter 4"]);
  Object.assign(part, { start: 20, end: 30 });
  rerender(rows("letter 4"));
  expect(stops(container)).toEqual(["letter 20"]);
});

it("a heading between the rows is never the stop", () => {
  Object.assign(part, { start: 1, end: 10 });
  const { container } = render(rows(null, ["cedar", "Waiting for Bo", "birch"], "Waiting for Bo"));
  expect(stops(container)).toEqual(["birch"]);
});
