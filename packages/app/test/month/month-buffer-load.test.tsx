/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MonthView } from "../../src/month/index.js";
import { actLog, rangeInput, Words } from "../support/range-world.js";
import type { MonthRun } from "../../src/month/use-month-run.js";
import type { HeldEdge } from "@ohmail/app-logic/calendar";

vi.mock("../../src/calendar/patterns.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calendar/patterns.js")>()),
  useMailPatterns: () => true,
}));

afterEach(cleanup);

type Span = { readonly from: string; readonly to: string };

const edgeAt = (later: string, load: (span: Span) => Promise<boolean>): HeldEdge => ({
  earlier: null,
  later,
  load,
});

const monthInput = () => rangeInput({ anchor: "2028-01-15", events: [], weekStart: 0, device: "desktop" });

/** A scrolled run: the buffer reaches past the last visible day. */
const run: MonthRun = {
  month: "2028-01",
  first: "2027-12-13",
  last: "2028-02-20",
  count: 10,
  visibleFirst: "2027-12-27",
  visibleLast: "2028-02-06",
  start: 0,
  rowHeight: 100,
  height: 1000,
  scrollRef: () => undefined,
  scrollElement: null,
  onScroll: () => undefined,
  jump: () => undefined,
};

const view = (later: string, load: (span: Span) => Promise<boolean>) => (
  <Words lang="en">
    <MonthView input={monthInput()} acts={actLog().acts} edge={edgeAt(later, load)} run={run} />
  </Words>
);

describe("loading later appointments", () => {
  it("shows no press where the held edge is past the last visible day", () => {
    const load = vi.fn(async () => true);
    const { rerender } = render(view("2028-02-10", load));
    expect(screen.queryByRole("button", { name: "Load later" })).toBeNull();
    rerender(view("2028-02-06", load));
    expect(screen.queryByRole("button", { name: "Load later" })).toBeNull();
  });

  it("still offers one press that reads past the visible month", async () => {
    const load = vi.fn(async () => true);
    const { rerender } = render(view("2028-02-10", load));
    rerender(view("2028-02-05", load));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Load later" }));
    });
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith({ from: "2028-02-06", to: "2028-03-04" });
  });
});
