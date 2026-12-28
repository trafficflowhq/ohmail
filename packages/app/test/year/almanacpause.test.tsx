/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { YearView } from "../../src/year/index.js";
import { actLog, at, ev, NO_EDGE, rangeInput, Words } from "../support/range-world.js";

const drawn = vi.hoisted(() => vi.fn());
vi.mock("@ohmail/ui/calendar", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/ui/calendar")>()),
  MiniMonth: () => {
    drawn();
    return null;
  },
}));

const stage = vi.hoisted(() => ({
  open: null as null | ((id: string | null) => void),
  anchor: null as null | ((day: string) => void),
  view: null as null | ((...args: string[]) => void),
}));

const input = rangeInput({
  anchor: "2026-11-16",
  today: "2026-11-16",
  open: null,
  events: [ev("event", "Visit", at(2026, 11, 16, 9), at(2026, 11, 16, 10))],
});

interface StageState {
  readonly anchor: string;
  readonly open: string | null;
  readonly view: (...args: string[]) => void;
}

function Stage() {
  return (
    <Words>
      <Inner />
    </Words>
  );
}

function Inner() {
  const [state, setState] = useState<StageState>({
    anchor: "2026-11-16",
    open: null,
    view: vi.fn(),
  });
  stage.anchor = (anchor) => setState({ anchor, open: state.open, view: vi.fn() });
  stage.open = (open) => setState({ anchor: state.anchor, open, view: vi.fn() });
  stage.view = state.view;
  return (
    <YearView
      input={{ ...input, anchor: state.anchor, open: state.open }}
      acts={{ ...actLog().acts, view: state.view }}
      edge={NO_EDGE}
    />
  );
}

afterEach(cleanup);
beforeEach(() => drawn.mockClear());

describe("the year grid holds when the side agenda opens an appointment", () => {
  it("keeps the twelve months when only the opened appointment moves", () => {
    const { container } = render(<Stage />);
    expect(drawn).toHaveBeenCalledTimes(12);
    act(() => stage.open!("event"));
    expect(drawn).toHaveBeenCalledTimes(12);
    fireEvent.click(container.querySelectorAll(".cal-yr-name")[0]!);
    expect(stage.view).toHaveBeenCalledTimes(1);
    expect(stage.view).toHaveBeenCalledWith("month", "2026-01-01");
  });

  it("draws the twelve months again when the picked day moves", () => {
    render(<Stage />);
    expect(drawn).toHaveBeenCalledTimes(12);
    act(() => stage.anchor!("2026-11-17"));
    expect(drawn).toHaveBeenCalledTimes(24);
  });
});
