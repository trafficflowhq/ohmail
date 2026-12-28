/** @vitest-environment jsdom */
/** Opening a plain letter reuses the stream's cached partition: only an open lift changes membership. */
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EngineMessage } from "@ohmail/wire";
import { feedPartition, isLifted, type EntityReader } from "@ohmail/client-engine";
import { useGroundPartition } from "../../src/streams/live.js";

const mocks = vi.hoisted(() => ({ reader: undefined as unknown }));

vi.mock("../../src/engine/context.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/engine/context.js")>();
  return { ...real, useDerivedVersion: () => 1 };
});
vi.mock("../../src/reading/presented-mirror.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/reading/presented-mirror.js")>();
  return { ...real, usePresented: () => mocks.reader };
});

const iso = (day: number) => new Date(Date.UTC(2026, 0, day, 9)).toISOString();
const letter = (id: string, day: number, lifted: boolean): EngineMessage =>
  ({
    id,
    folder: "ohmail/News",
    date: iso(day),
    unread: true,
    ...(lifted ? { needsAction: { place: "ohmail/News", openedAt: iso(day) } } : {}),
  }) as unknown as EngineMessage;
const letters = [letter("a", 4, false), letter("b", 3, false), letter("c", 2, true), letter("d", 1, true)];
const stored = new Map(letters.map((m) => [m.id, m]));
const reader: EntityReader = {
  version: () => 1,
  list: <T>(type: string) => (type === "message" ? [...letters] : []) as T[],
  get: <T>(type: string, id: string) => (type === "message" ? stored.get(id) : undefined) as T | undefined,
} as unknown as EntityReader;
mocks.reader = reader;

describe("a plain open reuses the stream's cached partition", () => {
  it("keeps one partition for opens that are not lifts, and one per lifted open", () => {
    const { result, rerender } = renderHook(
      ({ keepOpen }: { keepOpen: string | null }) => useGroundPartition("reads", keepOpen),
      { initialProps: { keepOpen: null as string | null } },
    );
    const first = result.current;
    const openOf = (keepOpen: string | null) => feedPartition(reader, "reads", keepOpen);
    expect(letters.filter(isLifted).map((m) => m.id)).toEqual(["c", "d"]);
    expect(first).toEqual(openOf(null));
    expect(first.fresh.map((m) => m.id)).toEqual(["a", "b"]);

    for (const id of ["a", "b", "missing"]) {
      rerender({ keepOpen: id });
      expect(result.current).toBe(first);
      expect(result.current).toEqual(openOf(id));
    }

    for (const id of ["c", "d"]) {
      rerender({ keepOpen: id });
      expect(result.current).not.toBe(first);
      expect(result.current).toEqual(openOf(id));
      expect(result.current.fresh.map((m) => m.id)).toEqual(["a", "b", id]);
      expect(result.current.newCount).toBe(3);
    }

    rerender({ keepOpen: null });
    expect(result.current).toBe(first);
  });
});
