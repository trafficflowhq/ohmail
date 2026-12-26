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

async function pressLoadLater() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Load later" }));
  });
}

describe("loading later appointments", () => {
  it("one press reads from the day after the held edge through the grid's last day", async () => {
    const load = vi.fn(async () => true);
    render(
      <Words lang="en">
        <MonthView input={monthInput()} acts={actLog().acts} edge={edgeAt("2027-11-16", load)} />
      </Words>,
    );
    await pressLoadLater();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith({ from: "2027-11-17", to: "2028-02-06" });
  });

  it("a scrolled run asks for the same span, from its visible last day and never its buffered last", async () => {
    const load = vi.fn(async () => true);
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
    render(
      <Words lang="en">
        <MonthView input={monthInput()} acts={actLog().acts} edge={edgeAt("2027-11-16", load)} run={run} />
      </Words>,
    );
    await pressLoadLater();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith({ from: "2027-11-17", to: "2028-02-06" });
  });

  it("keeps the four-week floor where the edge is near the grid", async () => {
    const load = vi.fn(async () => true);
    render(
      <Words lang="en">
        <MonthView input={monthInput()} acts={actLog().acts} edge={edgeAt("2028-01-31", load)} />
      </Words>,
    );
    await pressLoadLater();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith({ from: "2028-02-01", to: "2028-02-28" });
  });
});
