/** @vitest-environment jsdom */
import type { ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { AllDayRow } from "@ohmail/ui/calendar";
import { dayTarget } from "../../src/calendar/calendar-drag-target.js";

const originals = { hits: document.elementsFromPoint };
afterEach(() => {
  document.elementsFromPoint = originals.hits;
  cleanup();
});

const row = (children: ReactNode) => (
  <AllDayRow label="All day" days={2} targets={["2026-12-28", "2026-12-29"]}>
    {children}
  </AllDayRow>
);

/** Give each drop cell a fixed rectangle so the pointer point resolves to a day. */
function stubRects(lane: HTMLElement) {
  lane.querySelectorAll<HTMLElement>("[data-cal-drop-day]").forEach((cell, index) => {
    cell.getBoundingClientRect = () => ({ left: index * 100, right: (index + 1) * 100 }) as DOMRect;
  });
}

function mount(children: ReactNode) {
  const view = render(row(children));
  const lane = view.container.querySelector<HTMLElement>("[data-cal-all-day-lane]")!;
  document.elementsFromPoint = () => [lane];
  stubRects(lane);
  return { view, lane };
}

it("pastes on the pointed weekday even when the lane holds nothing", () => {
  const { view, lane } = mount([]);
  const hit = dayTarget(view.container, { clientX: 150, clientY: 2 });
  expect(hit?.dataset.calDropDay).toBe("2026-12-29");
  expect(hit?.dataset.calDropKind).toBe("all-day");
  expect(lane.hasAttribute("data-none")).toBe(true);
  expect(lane.getAttribute("role")).toBeNull();
});

it("keeps the same day once the lane holds an event", () => {
  const { view, lane } = mount([]);
  view.rerender(row(<span>Trip</span>));
  stubRects(lane);
  const hit = dayTarget(view.container, { clientX: 150, clientY: 2 });
  expect(hit?.dataset.calDropDay).toBe("2026-12-29");
  expect(lane.getAttribute("role")).toBe("group");
  expect(lane.getAttribute("aria-label")).toBe("All day");
});
