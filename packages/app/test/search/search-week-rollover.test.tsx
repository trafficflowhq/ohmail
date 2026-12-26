/**
 * WHAT THE TEST ASKS: a date preset ends on the day it is pressed. When the host gives no day (NONE), the
 * window is computed from the clock at the moment of the press, so a window opened just before midnight still
 * ends on today after midnight. A fixed host day is kept as it is.
 */
/** @vitest-environment jsdom */
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SearchListModel } from "@ohmail/app-logic/search";
import { SearchRefine } from "../../src/search/SearchNarrow.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { NONE } from "../../src/host/index.js";
import searchEn from "../../messages/search.en.json" with { type: "json" };

let hostDay: Date | typeof NONE;
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ host: { session: { today: hostDay } } }),
}));

const setDate = vi.fn();
function model() {
  return { date: null, unread: false, setDate, setUnread: () => {} } as unknown as SearchListModel;
}

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

it("a preset pressed after midnight ends on the new day", () => {
  hostDay = NONE;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 25, 23, 59, 59));
  const view = render(
    <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
      <SearchRefine model={model()} />
    </TextProvider>,
  );
  fireEvent.click(view.getByRole("button", { name: "Date" }));
  vi.setSystemTime(new Date(2026, 11, 26, 0, 0, 1));
  fireEvent.click(view.getByRole("menuitem", { name: "This week" }));
  expect(setDate).toHaveBeenLastCalledWith({ from: "2026-12-20", to: "2026-12-26" });
});

it("a fixed host day keeps the window it gives", () => {
  hostDay = new Date(2026, 11, 25);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 26, 0, 0, 1));
  const view = render(
    <TextProvider locale="en" messages={searchEn as Messages} timeZone="UTC">
      <SearchRefine model={model()} />
    </TextProvider>,
  );
  fireEvent.click(view.getByRole("button", { name: "Date" }));
  fireEvent.click(view.getByRole("menuitem", { name: "This week" }));
  expect(setDate).toHaveBeenLastCalledWith({ from: "2026-12-19", to: "2026-12-25" });
});
