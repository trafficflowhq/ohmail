/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SearchView } from "../../src/calsearch/index.js";
import { actLog, rangeInput, Words, type ActLog } from "../support/range-world.js";

const holder = vi.hoisted(() => ({ preview: true }));

vi.mock("../../src/calendar/patterns.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/calendar/patterns.js")>();
  return { ...actual, useMailPatterns: () => holder.preview };
});

afterEach(cleanup);

const view = () => {
  const log: ActLog = actLog();
  const out = render(
    <Words>
      <SearchView input={rangeInput()} acts={log.acts} held={null} query="20 nov" onQuery={vi.fn()} />
    </Words>,
  );
  return log;
};

/** One list as a reader sees it: how many items, their places, and whether a heading hides inside. */
const shape = (list: Element) => {
  const items = [...list.querySelectorAll('[role="listitem"]')];
  return {
    items: items.length,
    places: items.map((i) => [i.getAttribute("aria-posinset"), i.getAttribute("aria-setsize")]),
    headings: list.querySelectorAll("h2").length,
  };
};

const lists = () => [...document.querySelectorAll('[role="list"]')];

describe("the date button keeps a list of its own", () => {
  it("in preview the date button is one item in a list of one, the events count on their own", () => {
    holder.preview = true;
    view();
    const found = lists();
    expect(found.length).toBe(2);
    const dateItem = screen.getByRole("button", { name: /Go to a date/ }).closest('[role="listitem"]');
    expect(dateItem?.parentElement?.getAttribute("role")).toBe("list");
    expect(shape(dateItem!.parentElement!)).toEqual({ items: 1, places: [["1", "1"]], headings: 0 });
    const events = found.find((l) => l !== dateItem!.parentElement)!;
    expect(shape(events)).toEqual({
      items: 2,
      places: [
        ["1", "2"],
        ["2", "2"],
      ],
      headings: 0,
    });
  });
  it("without preview each list keeps plain items and Enter still opens the day", () => {
    holder.preview = false;
    const log = view();
    const found = lists();
    expect(found.map((l) => shape(l).items)).toEqual([1, 2]);
    expect(found.every((l) => shape(l).headings === 0)).toBe(true);
    for (const item of document.querySelectorAll('[role="listitem"]')) {
      expect(item.parentElement?.closest('[role="listitem"]')).toBe(null);
    }
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
    expect(log.said).toEqual(["view day 2026-11-20"]);
  });
});
