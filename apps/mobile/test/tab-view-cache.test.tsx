import React from "react";
import { act, create } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { TabViewsProvider, useTabViews } from "../src/state/tab-views";
import type { World } from "../src/state/world";

it("paints retained rows on navigation, refreshes them off the press, and drops them across accounts", async () => {
  const tasks = new Map<number, () => void>();
  let serial = 0;
  vi.stubGlobal("requestIdleCallback", (f: () => void) => {
    tasks.set(++serial, f);
    return serial;
  });
  vi.stubGlobal("cancelIdleCallback", (id: number) => tasks.delete(id));
  const seen: number[] = [];
  const doorCounts: number[] = [];
  const world = (key: string, n: number) =>
    ({
      worldKey: key,
      get reads() {
        return { newCount: n };
      },
      ohbox: {},
      receipts: {},
      screener: {},
      doorbell: { initials: [], count: n },
      search: { people: [] },
    }) as unknown as World;
  function Screen({ w }: { w: World }) {
    const views = useTabViews(w);
    seen.push(views.reads.newCount);
    doorCounts.push(views.doorbell.count);
    return null;
  }
  const draw = (w: World) => (
    <TabViewsProvider world={w} projection={w} scope={w.worldKey} locale="en" zone="UTC">
      <Screen w={w} />
    </TabViewsProvider>
  );
  const flushIdle = async () => {
    while (tasks.size) {
      const [id, task] = [...tasks][0]!;
      tasks.delete(id);
      await act(task);
    }
  };
  let tree: ReturnType<typeof create> | undefined;
  try {
    await act(() => {
      tree = create(draw(world("first", 1)));
    });
    await flushIdle();
    await act(() => tree!.update(draw(world("first", 2))));
    expect(seen.at(-1)).toBe(1);
    expect(doorCounts.at(-1)).toBe(1);
    await flushIdle();
    expect(seen.at(-1)).toBe(2);
    expect(doorCounts.at(-1)).toBe(2);
    await act(() => tree!.update(draw(world("second", 9))));
    expect(seen.at(-1)).toBe(9);
  } finally {
    await act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});
