/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useEventLetters } from "../../src/calendar/use-event-letters.js";

/**
 * A meeting opens its letters by arrival even when some letters carry no Date header: the recorded
 * arrival orders what the header cannot.
 */
const world = vi.hoisted(() => ({ messages: [] as unknown[] }));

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

const event = { recordId: "r", viewOnly: false } as Parameters<typeof useEventLetters>[0];

it("orders undated invitation letters by the recorded arrival", () => {
  world.messages = [
    {
      id: "letter-a",
      date: "2026-11-12T00:00:00.000Z",
      arrivedAt: "2026-11-12T00:00:00.000Z",
      invitation: { uid: "u", calendarEventId: "r" },
    },
    {
      id: "letter-b",
      date: null,
      arrivedAt: "2026-11-13T00:00:00.000Z",
      invitation: { uid: "u", calendarEventId: "r" },
    },
    {
      id: "letter-c",
      date: null,
      arrivedAt: "2026-11-14T00:00:00.000Z",
      invitation: { uid: "other", calendarEventId: "r" },
    },
  ];
  const view = renderHook(() => useEventLetters(event));
  const asked = ["letter-c", "letter-b", "letter-a"];
  expect(view.result.current.letters.map((letter) => letter.id)).toEqual(asked);
  expect(view.result.current.links.map((link) => link.id)).toEqual(asked);
});

it("keeps the sort header ahead of the header and the arrival", () => {
  world.messages = [
    {
      id: "letter-a",
      date: null,
      sortAt: "2026-11-15T00:00:00.000Z",
      invitation: { uid: "u", calendarEventId: "r" },
    },
    {
      id: "letter-b",
      date: "2026-11-13T00:00:00.000Z",
      arrivedAt: "2026-11-13T00:00:00.000Z",
      invitation: { uid: "u", calendarEventId: "r" },
    },
    {
      id: "letter-c",
      date: "2026-11-14T00:00:00.000Z",
      arrivedAt: "2026-11-14T00:00:00.000Z",
      invitation: { uid: "other", calendarEventId: "r" },
    },
  ];
  const view = renderHook(() => useEventLetters(event));
  const asked = ["letter-a", "letter-c", "letter-b"];
  expect(view.result.current.letters.map((letter) => letter.id)).toEqual(asked);
  expect(view.result.current.links.map((link) => link.id)).toEqual(asked);
});
