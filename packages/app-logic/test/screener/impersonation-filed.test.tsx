/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FOLDER_OF_VIEW, type OhmailEngine } from "@ohmail/client-engine";
import type { AutoFiledItemWire } from "@ohmail/wire";
import { useImpersonationFiled } from "../../src/screener/impersonation-filed.js";

const now = Date.UTC(2026, 10, 9, 12);
const day = 24 * 60 * 60 * 1000;
const item = (age: number, messageId = "first"): AutoFiledItemWire => ({
  messageId,
  filedAt: new Date(now - age).toISOString(),
  to: FOLDER_OF_VIEW.spam,
  why: "impersonation",
  from: null,
  subject: null,
  brand: null,
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  localStorage.clear();
});

afterEach(() => vi.useRealTimers());

async function mount(items: AutoFiledItemWire[]) {
  const engine = { autoFiled: async () => ({ items, more: false }) } as OhmailEngine;
  const model = renderHook(() => useImpersonationFiled(engine, false, "", "account"));
  await act(async () => {
    await Promise.resolve();
  });
  return model;
}

it("remembers the displayed filing and dismisses it after a short dwell", async () => {
  const view = await mount([item(1000)]);
  expect(view.result.current.notice?.lineCount).toBe(1);
  act(() => view.result.current.notice!.present());
  act(() => {
    vi.advanceTimersByTime(4000);
  });
  expect(view.result.current.notice?.lineCount).toBe(1);
  act(() => {
    vi.advanceTimersByTime(4000);
  });
  expect(view.result.current.notice).toBeNull();
  view.unmount();
  const reopened = await mount([item(1000)]);
  expect(reopened.result.current.notice).toBeNull();
});

it("shows a different letter even when its filing has the same time", async () => {
  const sameTime = 1000;
  const view = await mount([item(sameTime)]);
  act(() => view.result.current.notice!.present());
  view.unmount();
  const reopened = await mount([item(sameTime), item(sameTime, "second")]);
  expect(reopened.result.current.notice?.items.map((letter) => letter.messageId)).toEqual(["second"]);
});

it("does not show filings that are already a day old", async () => {
  const view = await mount([item(day)]);
  expect(view.result.current.notice).toBeNull();
});

it("expires at a day even if the Screener stays open", async () => {
  const view = await mount([item(day - 1000)]);
  expect(view.result.current.notice?.lineCount).toBe(1);
  act(() => view.result.current.notice!.present());
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  expect(view.result.current.notice).toBeNull();
});
