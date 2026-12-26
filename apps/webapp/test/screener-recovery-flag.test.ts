/** @vitest-environment jsdom */
/** A rejected read at 503 raises the offline warning; a later read on a new stamp must clear it. */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { HostWires, Payloads } from "@ohmail/app/host";

const mocks = vi.hoisted(() => ({
  stamp: { value: 1 },
  heard: vi.fn(),
  note: vi.fn(),
  clear: vi.fn(),
}));

vi.mock("@ohmail/app-logic/consent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/consent")>()),
  useSettingsStamp: () => mocks.stamp.value,
}));

vi.mock("../app/shell/travelled-change", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../app/shell/travelled-change")>()),
  useTravelledChange: () => ({ heard: mocks.heard, note: mocks.note, clear: mocks.clear }),
}));

import { useScreeningPreference } from "../app/(product)/mailbox/use-screening-preferences";

type Wire = HostWires["screening"];

function deferred() {
  let settle: { resolve: (row: Payloads.ScreeningPreference) => void; reject: (e: unknown) => void } | null = null;
  const promise = new Promise<Payloads.ScreeningPreference>((res, rej) => { settle = { resolve: res, reject: rej }; });
  return { promise, resolve: (row: Payloads.ScreeningPreference) => settle?.resolve(row), reject: (e: unknown) => settle?.reject(e) };
}

afterEach(cleanup);

function makeWire() {
  const reads: ReturnType<typeof deferred>[] = [];
  const wire: Wire = {
    read: vi.fn(() => { const pending = deferred(); reads.push(pending); return pending.promise; }),
    change: vi.fn(),
  };
  return { wire, reads };
}

it("a read refused with 503 leaves the offline warning up and no ohbox", async () => {
  const { wire, reads } = makeWire();
  const { result } = renderHook(() => useScreeningPreference(wire));
  await act(async () => { reads[0].reject({ status: 503 }); });
  expect(result.current.offline).toBe(true);
  expect(result.current.ohbox).toBe(null);
});

it("a recovered read on the next stamp clears the offline warning", async () => {
  mocks.stamp.value = 1;
  const { wire, reads } = makeWire();
  const { result, rerender } = renderHook(() => useScreeningPreference(wire));
  await act(async () => { reads[0].reject({ status: 503 }); });
  expect(result.current.offline).toBe(true);

  mocks.stamp.value = 2;
  rerender();
  const row: Payloads.ScreeningPreference = { ohboxPolicy: null, ohboxBar: "Fresh", defaultBar: "Default words" };
  await act(async () => { reads[1].resolve(row); });
  expect(result.current.ohbox?.bar).toBe("Fresh");
  expect(result.current.offline).toBe(false);
  expect(mocks.heard).toHaveBeenCalledWith(row, false);
  expect(wire.change).not.toHaveBeenCalled();
});