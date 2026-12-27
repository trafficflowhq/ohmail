/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSlotDraft } from "../../src/calendar/use-slot-draft.js";

const DAY = "2026-12-29";
const create = vi.fn() as unknown as Parameters<typeof useSlotDraft>[0];

function mountCell() {
  const view = document.createElement("div");
  view.className = "cal-body-view";
  const cell = document.createElement("div");
  cell.dataset.calDropKind = "month";
  cell.dataset.calDropDay = DAY;
  view.append(cell);
  document.body.append(view);
  return cell;
}

function renderSlot(page = "month", phone = true) {
  return renderHook(
    (p: { page: string; phone: boolean }) => useSlotDraft(create, p.page, undefined, undefined, p.phone),
    { initialProps: { page, phone } },
  );
}

/** A touch hold of 440 ms on the month cell, then a release at the same spot. */
function holdMonth(startSlot: ReturnType<typeof useSlotDraft>["startSlot"], cell: HTMLElement) {
  const pointer = {
    button: 0,
    altKey: false,
    isPrimary: true,
    pointerType: "touch",
    currentTarget: cell,
    target: cell,
    nativeEvent: { pointerId: 7, clientX: 30, clientY: 40, pointerType: "touch" },
  } as never;
  act(() => {
    startSlot?.(DAY, pointer);
  });
  act(() => {
    vi.advanceTimersByTime(440);
  });
  act(() => {
    document.dispatchEvent(
      Object.assign(new Event("pointerup", { bubbles: true }), {
        pointerId: 7,
        clientX: 30,
        clientY: 40,
        pointerType: "touch",
        altKey: false,
      }),
    );
  });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
  document.body.innerHTML = "";
});

describe("the phone date menu follows the view", () => {
  it("a hold opens the menu for that day while the month is shown on a phone", () => {
    vi.useFakeTimers();
    const cell = mountCell();
    const view = renderSlot();
    holdMonth(view.result.current.startSlot, cell);
    view.rerender({ page: "month", phone: true });
    expect(view.result.current.menu.context?.day).toBe(DAY);
  });

  it("leaving the month closes the date menu and keeps it closed when the month returns", () => {
    vi.useFakeTimers();
    const cell = mountCell();
    const view = renderSlot();
    holdMonth(view.result.current.startSlot, cell);
    view.rerender({ page: "week", phone: true });
    expect(view.result.current.menu.context).toBeNull();
    view.rerender({ page: "month", phone: true });
    expect(view.result.current.menu.context).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("unfolding to a wider device closes the date menu and keeps it closed", () => {
    vi.useFakeTimers();
    const cell = mountCell();
    const view = renderSlot();
    holdMonth(view.result.current.startSlot, cell);
    view.rerender({ page: "month", phone: false });
    expect(view.result.current.menu.context).toBeNull();
    view.rerender({ page: "month", phone: true });
    expect(view.result.current.menu.context).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });
});
