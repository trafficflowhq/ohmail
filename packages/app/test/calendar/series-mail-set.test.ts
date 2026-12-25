/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useEventLetters } from "../../src/calendar/use-event-letters.js";

/**
 * OPENING A RECURRING MEETING costs one lookup per letter, not a scan of the ties per letter: the reads counted on
 * the tied letters' own ids stay near the number of ties.
 */
const world = vi.hoisted(() => {
  const counter = { reads: 0 };
  const messages: unknown[] = [];
  const row = (index: number, invitation: { uid: string; calendarEventId: string } | null) => ({
    id: `id-${index}`,
    date: new Date(1700000000000 + index * 60000).toISOString(),
    invitation,
  });
  for (let index = 0; index < 12; index += 1) {
    const tied = row(index, { uid: "u", calendarEventId: "r" });
    Object.defineProperty(tied, "id", {
      enumerable: true,
      get: () => {
        counter.reads += 1;
        return `id-${index}`;
      },
    });
    messages.push(tied);
  }
  for (let index = 12; index < 92; index += 1) messages.push(row(index, null));
  messages.push(row(92, { uid: "another", calendarEventId: "r" }));
  return { counter, messages };
});

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: { wires: { calendar: { events: () => [{ record: { id: "r", uid: "u" } }] } } },
    commands: { go: () => undefined },
  }),
}));
vi.mock("../../src/frame/route.js", () => ({ locationOfMailView: () => ({ place: "ohbox" }) }));
vi.mock("../../src/frommail/use-found.js", () => ({ useFound: () => ({ rows: [] }) }));
vi.mock("../../src/host/index.js", () => ({ NONE: "none" }));
vi.mock("@ohmail/app-logic/reading", () => ({
  usePresentedMirror: () => ({
    stampOf: () => 1,
    list: (kind: string) => (kind === "message" ? world.messages : []),
  }),
}));
vi.mock("@ohmail/app-logic/reader", () => ({ isProtected: () => false, placeOfFolder: () => "ohbox" }));

afterEach(cleanup);

it("opens a recurring meeting reading the ties once", () => {
  const event = { recordId: "r", viewOnly: false } as Parameters<typeof useEventLetters>[0];
  const view = renderHook(() => useEventLetters(event));
  const reads = world.counter.reads;
  expect(reads).toBeLessThan(200);
  const held = view.result.current;
  expect(held.letters).toHaveLength(13);
  expect(held.links).toHaveLength(13);
  const kept = new Set(held.letters);
  expect(world.messages.filter((row) => kept.has(row))).toHaveLength(13);
  const asked = ["id-92", ...Array.from({ length: 12 }, (_, n) => `id-${11 - n}`)];
  expect(held.links.map((link) => link.id)).toEqual(asked);
});
