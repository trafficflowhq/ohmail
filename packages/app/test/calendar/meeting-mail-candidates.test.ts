/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useEventLetters } from "../../src/calendar/use-event-letters.js";

/**
 * OPENING AN ORDINARY MEETING reads only invitations, unless a suggestion points at mail this record already holds;
 * the ordinary message's id must stay unread while there is nothing to match it against.
 */
const world = vi.hoisted(() => {
  const reads = { plain: 0 };
  const messages: unknown[] = [];
  const rows: { alreadyOn?: { event: string }; messageId: string; mailboxId: string }[] = [];
  const at = (day: number) => new Date(1700000000000 + day * 86400000).toISOString();
  const plain = { date: at(0), mailboxId: "b", invitation: null };
  Object.defineProperty(plain, "id", {
    enumerable: true,
    get: () => {
      reads.plain += 1;
      return "plain";
    },
  });
  const tied = { id: "tied-one", date: at(1), invitation: { uid: "u", calendarEventId: undefined } };
  const invited = { id: "invited-one", date: at(2), invitation: { uid: "other", calendarEventId: "r" } };
  messages.push(plain, tied, invited);
  return { reads, messages, rows };
});

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: { wires: { calendar: { events: () => [{ record: { id: "r", uid: "u" } }] } } },
    commands: { go: () => undefined },
  }),
}));
vi.mock("../../src/frame/route.js", () => ({ locationOfMailView: () => ({ place: "ohbox" }) }));
vi.mock("../../src/frommail/use-found.js", () => ({ useFound: () => ({ rows: world.rows }) }));
vi.mock("../../src/host/index.js", () => ({ NONE: "none" }));
vi.mock("@ohmail/app-logic/reading", () => ({
  usePresentedMirror: () => ({
    stampOf: () => 1,
    list: (kind: string) => (kind === "message" ? world.messages : []),
  }),
}));
vi.mock("@ohmail/app-logic/reader", () => ({ isProtected: () => false, placeOfFolder: () => "ohbox" }));

afterEach(cleanup);

it("opens an ordinary meeting without reading the plain message id", () => {
  world.rows.length = 0;
  const event = { recordId: "r", viewOnly: false } as Parameters<typeof useEventLetters>[0];
  const view = renderHook(() => useEventLetters(event));
  const held = view.result.current;
  expect(held.links.map((link) => link.id)).toEqual(["invited-one", "tied-one"]);
  expect(world.reads.plain).toBe(0);
});

it("keeps the plain message when a suggestion says it is already on the record", () => {
  world.rows.length = 0;
  world.rows.push({ alreadyOn: { event: "r" }, messageId: "plain", mailboxId: "b" });
  const event = { recordId: "r", viewOnly: false } as Parameters<typeof useEventLetters>[0];
  const view = renderHook(() => useEventLetters(event));
  const held = view.result.current;
  expect(held.links.map((link) => link.id)).toEqual(["invited-one", "tied-one", "plain"]);
});
