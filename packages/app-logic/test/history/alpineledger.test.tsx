/** @vitest-environment jsdom */
import type { OhmailEngine } from "@ohmail/client-engine";
import type { EngineMessage } from "@ohmail/wire";
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useStoreTimeline } from "../../src/session/store-timeline.js";

const harness = vi.hoisted(() => ({
  zone: "UTC",
  timeline: vi.fn(() =>
    Promise.resolve({
      state: "ready",
      timeline: {
        total: 1,
        undated: 0,
        months: [
          {
            month: harness.zone === "Europe/Zurich" ? "2026-09" : "2026-08",
            count: 1,
            first: { id: "00000000-0000-4000-8000-000000000001", date: "2026-08-31T23:30:00.000Z" },
          },
        ],
      },
    }),
  ),
}));

vi.mock("../../src/reader/head-model.js", () => ({
  readerZone: () => harness.zone,
}));

vi.mock("../../src/session/session-reask.js", () => ({
  useSessionReask: () => false,
}));

/** One letter late on the last evening of the month: UTC and Zurich disagree on its month. */
const LETTER = { id: "00000000-0000-4000-8000-000000000001", date: "2026-08-31T23:30:00.000Z" };

function makeEngine(): OhmailEngine {
  return {
    storePagesAvailable: () => true,
    storeChanges: () => 0,
    subscribe: () => () => {},
    resetStorePages: () => {},
    peekStorePage: () => [LETTER],
    storePageRow: (m: unknown) => m,
    pageStore: () => Promise.resolve({ state: "ready", items: [LETTER], nextCursor: null }),
    timeline: harness.timeline,
  } as unknown as OhmailEngine;
}

describe("history's month jumps follow the reader's clock after travel", () => {
  beforeEach(() => {
    harness.zone = "UTC";
    harness.timeline.mockClear();
  });

  it("re-reads the timeline in the new zone when the reader moves", async () => {
    const engine = makeEngine();
    const items = [LETTER] as unknown as EngineMessage[];
    const { result, rerender, unmount } = renderHook(() => useStoreTimeline(engine, 1, items));
    await act(async () => {});
    expect(result.current.segments[0]).toMatchObject({ month: "2026-08", start: 0 });

    harness.zone = "Europe/Zurich";
    await act(async () => {
      rerender();
    });
    await act(async () => {});
    expect(result.current.segments[0]).toMatchObject({ month: "2026-09", start: 0 });
    expect(harness.timeline).toHaveBeenCalledTimes(2);

    await act(async () => {
      rerender();
    });
    expect(harness.timeline).toHaveBeenCalledTimes(2);
    unmount();
  });
});
