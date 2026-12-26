/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useCalendarLetter, useLetterWay } from "../../src/calendar/use-event-letters.js";

/**
 * THE BRIDGE from an invitation to its letter reads a single message by its key. It never walks the whole message
 * list, and it stays quiet once the letter is gone from the mirror.
 */
const world = vi.hoisted(() => {
  const held = new Map<string, { id: string; mailboxId: string; subject: string; folder: string }>([
    ["letter-one", { id: "letter-one", mailboxId: "b", subject: "cedar dinner", folder: "inbox" }],
  ]);
  const get = vi.fn((kind: string, id: string) => (kind === "message" ? held.get(id) : undefined));
  const list = vi.fn(() => [] as unknown[]);
  const go = vi.fn(() => undefined);
  return { get, list, go, held };
});

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: { capabilities: { products: "both" } },
    commands: { go: world.go },
  }),
}));
vi.mock("../../src/frame/route.js", () => ({ locationOfMailView: () => ({ place: "ohbox" }) }));
vi.mock("../../src/frommail/use-found.js", () => ({ useFound: () => ({ rows: [] }) }));
vi.mock("../../src/host/index.js", () => ({ NONE: "none" }));
vi.mock("@ohmail/app-logic/reading", () => ({
  usePresentedMirror: () => ({ get: world.get, list: world.list, stampOf: () => 1 }),
}));
vi.mock("@ohmail/app-logic/reader", () => ({ isProtected: () => false, placeOfFolder: () => "ohbox" }));

afterEach(cleanup);

it("opens the letter by key, and answers nothing once the letter is gone", () => {
  const way = renderHook(() => useLetterWay()).result.current;
  const open = way("letter-one");
  expect(world.get).toHaveBeenCalledWith("message", "letter-one");
  expect(world.list).not.toHaveBeenCalledWith("message");
  expect(open).toBeDefined();
  open?.();
  expect(world.go).toHaveBeenCalledWith({ place: "ohbox", open: "letter-one" }, { entered: true });
  world.held.delete("letter-one");
  expect(way("letter-one")).toBeUndefined();
});

it("finds the letter for its mailbox and refuses another mailbox", () => {
  world.held.set("letter-one", {
    id: "letter-one",
    mailboxId: "b",
    subject: "cedar dinner",
    folder: "inbox",
  });
  const held = renderHook(() => useCalendarLetter("letter-one", "b")).result.current;
  expect(held?.subject).toBe("cedar dinner");
  expect(held?.open).toBeDefined();
  expect(world.list).not.toHaveBeenCalledWith("message");
  cleanup();
  const other = renderHook(() => useCalendarLetter("letter-one", "elsewhere")).result.current;
  expect(other).toBeUndefined();
});
