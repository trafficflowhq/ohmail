import { expect, it } from "vitest";
import { homeTop } from "../../src/calendar/grid/scroller.js";

it("puts an invitation above the open event sheet, even inside the usual grid viewport", () => {
  const positions = { from: 6 * 60, hourPx: 28, viewPx: 500, openTop: 16 * 28 };
  expect(homeTop(positions)).toBe(6 * 28);
  expect(homeTop({ ...positions, revealOpen: true })).toBe(15 * 28);
});

it("restores the original visible hours after the temporary drag date", () => {
  const positions = { from: 6 * 60, hourPx: 28, viewPx: 500, openTop: null };
  expect(homeTop({ ...positions, rememberedTop: 145 })).toBe(145);
  expect(homeTop({ ...positions, rememberedTop: 0 })).toBe(0);
  expect(homeTop(positions)).toBe(6 * 28);
});
