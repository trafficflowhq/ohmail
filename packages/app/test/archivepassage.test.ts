/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useCalendarLetter } from "../src/calendar/use-event-letters.js";

/**
 * A letter still in the presented mirror but with no folder entry for its folder opens from the meeting through
 * History; a letter with a folder entry of the same mailbox keeps its folder way.
 */
const world = vi.hoisted(() => {
  const held = new Map<string, { id: string; mailboxId: string; subject: string; folder: string }>([
    ["letter-one", { id: "letter-one", mailboxId: "b", subject: "Dinner", folder: "Archive" }],
  ]);
  const get = vi.fn((kind: string, id: string) => (kind === "message" ? held.get(id) : undefined));
  const list = vi.fn((): unknown[] => []);
  const go = vi.fn(() => undefined);
  return { get, list, go, held };
});

vi.mock("../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: { capabilities: { products: "both" }, features: { places: { history: {} } } },
    commands: { go: world.go },
  }),
}));
vi.mock("../src/frame/route.js", () => ({ locationOfMailView: () => null }));
vi.mock("../src/frommail/use-found.js", () => ({ useFound: () => ({ rows: [] }) }));
vi.mock("../src/host/index.js", () => ({ NONE: "none" }));
vi.mock("@ohmail/app-logic/reading", () => ({
  usePresentedMirror: () => ({ get: world.get, list: world.list, stampOf: () => 1 }),
}));
vi.mock("@ohmail/app-logic/reader", () => ({ isProtected: () => false, placeOfFolder: () => null }));

afterEach(cleanup);

it("a folderless letter opens from the meeting through History, in Archive and in Sent", () => {
  for (const folder of ["Archive", "Sent"]) {
    cleanup();
    world.held.set("letter-one", { id: "letter-one", mailboxId: "b", subject: "Dinner", folder });
    const held = renderHook(() => useCalendarLetter("letter-one", "b")).result.current;
    expect(held?.subject).toBe("Dinner");
    held?.open?.();
    expect(world.go).toHaveBeenCalledWith(
      { place: "history", sub: null, open: "letter-one" },
      { entered: true },
    );
  }
});

it("a letter with a folder entry of the same mailbox keeps its folder way", () => {
  world.held.set("letter-one", { id: "letter-one", mailboxId: "b", subject: "Dinner", folder: "Archive" });
  world.list.mockImplementation(() => [{ mailboxId: "b", name: "Archive", id: "box" }]);
  const held = renderHook(() => useCalendarLetter("letter-one", "b")).result.current;
  expect(held?.open).toBeDefined();
  held?.open?.();
  expect(world.go).toHaveBeenCalledWith(
    { place: "folder", sub: "box", open: "letter-one" },
    { entered: true },
  );
});
