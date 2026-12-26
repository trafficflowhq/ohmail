/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { YearView } from "../../src/year/index.js";
import { actLog, rangeInput, Words } from "../support/range-world.js";
import type { HeldEdge } from "@ohmail/app-logic/calendar";

vi.mock("../../src/calendar/patterns.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/calendar/patterns.js")>()),
  useMailPatterns: () => true,
}));
// The year grid would draw hundreds of day cells; this test only watches the notice.
vi.mock("@ohmail/ui/calendar", () => ({ MiniMonth: () => null }));

afterEach(cleanup);

type Span = { readonly from: string; readonly to: string };

const edgeAt = (later: string, load: (span: Span) => Promise<boolean>): HeldEdge => ({
  earlier: null,
  later,
  load,
});

const yearInput = () => rangeInput({ anchor: "2026-10-01", today: "2025-12-01", events: [] });

async function pressLoadLater() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Load later" }));
  });
}

describe("loading later appointments across the whole year", () => {
  it("reaches to the last day of the year when the held edge is early in it", async () => {
    const load = vi.fn(async () => true);
    render(
      <Words lang="en">
        <YearView input={yearInput()} acts={actLog().acts} edge={edgeAt("2026-09-30", load)} />
      </Words>,
    );
    await pressLoadLater();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith({ from: "2026-10-01", to: "2026-12-31" });
  });

  it("keeps the four-week floor where the held edge sits late in the year", async () => {
    const load = vi.fn(async () => true);
    render(
      <Words lang="en">
        <YearView input={yearInput()} acts={actLog().acts} edge={edgeAt("2026-12-15", load)} />
      </Words>,
    );
    await pressLoadLater();
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith({ from: "2026-12-16", to: "2027-01-12" });
  });
});
