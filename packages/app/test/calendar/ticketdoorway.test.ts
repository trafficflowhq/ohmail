/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCalendarLetter } from "../../src/calendar/use-event-letters.js";
import type { Route } from "../../src/frame/contract.js";
import { fragmentOf, routeOf } from "../../src/frame/route.js";

/**
 * A held sender's letter sits in a Screener folder, and the Screener's address carries no open letter:
 * the meeting's link must go through History instead, letter id intact, while known views keep their way.
 */
const world = vi.hoisted(() => {
  const held = new Map<string, { id: string; mailboxId: string; subject: string; folder: string }>();
  const get = vi.fn((kind: string, id: string) => (kind === "message" ? held.get(id) : undefined));
  const list = vi.fn((): unknown[] => []);
  const go = vi.fn((_target: unknown, _flags: unknown): void => {});
  // The folder-to-view words the engine's map holds; the app package may only take types from the engine.
  const views: Record<string, string | undefined> = {
    INBOX: "ohbox",
    "ohmail/Screener": "screener",
    "ohmail/Screened": "screened",
    "ohmail/Quarantine": "spam",
  };
  return { get, list, go, held, views };
});

vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({
    host: { capabilities: { products: "both" }, features: { places: { history: {} } } },
    commands: { go: world.go },
  }),
}));
vi.mock("../../src/frommail/use-found.js", () => ({ useFound: () => ({ rows: [] }) }));
vi.mock("../../src/host/index.js", async () => ({
  NONE: (await import("../../src/host/contract.js")).NONE,
}));
vi.mock("@ohmail/app-logic/reading", () => ({
  usePresentedMirror: () => ({ get: world.get, list: world.list, stampOf: () => 1 }),
}));
vi.mock("@ohmail/app-logic/reader", () => ({
  isProtected: () => false,
  placeOfFolder: (folder: string) => world.views[folder] ?? null,
}));

afterEach(cleanup);
beforeEach(() => {
  cleanup();
  world.go.mockClear();
  world.list.mockClear();
  world.list.mockReturnValue([]);
});

/** The route the last link would have written: the go call through the real address and back. */
function roundTrip(): Pick<Route, "place" | "sub" | "open"> {
  const to = world.go.mock.calls[0][0] as Pick<Route, "place" | "sub" | "open">;
  return routeOf(fragmentOf({ ...to, words: {}, stage: null }));
}

it("a held sender's letter opens from the meeting through History, letter id intact", () => {
  for (const folder of ["ohmail/Screener", "ohmail/Screened", "ohmail/Quarantine"]) {
    cleanup();
    world.go.mockClear();
    world.held.set("letter-one", { id: "letter-one", mailboxId: "b", subject: "Dinner", folder });
    const held = renderHook(() => useCalendarLetter("letter-one", "b")).result.current;
    expect(held?.subject).toBe("Dinner");
    held?.open?.();
    expect(world.go).toHaveBeenCalledWith(
      { place: "history", sub: null, open: "letter-one" },
      { entered: true },
    );
    expect(roundTrip().open).toBe("letter-one");
  }
});

it("a known view keeps its way and never reads the folder list", () => {
  world.held.set("letter-one", { id: "letter-one", mailboxId: "b", subject: "Dinner", folder: "INBOX" });
  const held = renderHook(() => useCalendarLetter("letter-one", "b")).result.current;
  held?.open?.();
  expect(world.go).toHaveBeenCalledWith({ place: "ohbox", sub: null, open: "letter-one" }, { entered: true });
  expect(roundTrip().open).toBe("letter-one");
  expect(world.list).not.toHaveBeenCalled();
});
