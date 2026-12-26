/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FOLDER_OF_VIEW, type OhmailEngine } from "@ohmail/client-engine";
import type { AutoFiledItemWire } from "@ohmail/wire";
import { useImpersonationFiled } from "../../src/screener/impersonation-filed.js";

const now = Date.UTC(2026, 10, 9, 12);
const item = (age: number, messageId: string): AutoFiledItemWire => ({
  messageId,
  filedAt: new Date(now - age).toISOString(),
  to: FOLDER_OF_VIEW.spam,
  why: "impersonation",
  from: null,
  subject: null,
  brand: null,
});

let mark = "";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  localStorage.clear();
  mark = "";
});

afterEach(() => vi.useRealTimers());

/** One filing dwells, a second arrives half the dwell later, the older one has passed its dwell. */
async function mountTwoArrivals() {
  const items: AutoFiledItemWire[] = [item(0, "first")];
  const engine = { autoFiled: async () => ({ items: [...items], more: false }) } as OhmailEngine;
  const view = renderHook(() => useImpersonationFiled(engine, false, mark, "account"));
  await act(async () => {
    await Promise.resolve();
  });
  act(() => view.result.current.notice!.present());
  act(() => {
    vi.advanceTimersByTime(3000);
  });
  items.unshift(item(-3000, "second"));
  mark = "spam shelf changed";
  view.rerender();
  await act(async () => {
    await Promise.resolve();
  });
  act(() => view.result.current.notice!.present());
  act(() => {
    vi.advanceTimersByTime(3500);
  });
  return view;
}

it("keeps only the notice that dwells when the review button takes focus", async () => {
  const view = await mountTwoArrivals();
  expect(view.result.current.notice?.items.map((letter) => letter.messageId)).toEqual(["second"]);
  expect(view.result.current.notice?.lineCount).toBe(1);
  act(() => view.result.current.notice!.hold(true));
  expect(view.result.current.notice?.items.map((letter) => letter.messageId)).toEqual(["second"]);
  expect(view.result.current.notice?.lineCount).toBe(1);
  view.unmount();
});

it("keeps the held notice past its dwell and opens the review on it alone", async () => {
  const view = await mountTwoArrivals();
  act(() => view.result.current.notice!.hold(true));
  act(() => {
    vi.advanceTimersByTime(3000);
  });
  expect(view.result.current.notice?.items.map((letter) => letter.messageId)).toEqual(["second"]);
  act(() => view.result.current.notice!.toggle());
  expect(view.result.current.notice?.open).toBe(true);
  expect(view.result.current.notice?.items.map((letter) => letter.messageId)).toEqual(["second"]);
  view.unmount();
});
