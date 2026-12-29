/** @vitest-environment jsdom */
/** THE COUNT THE HEAD SAYS UNDER THE LIST'S WORDS: every letter the folder is known to hold — the extra server
 * hits that joined the action surface and the letters that never matched alike, not only the rows the words matched. */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useFolderLive } from "../../src/folder/live.js";

const world = vi.hoisted(() => {
  const state = {
    rows: [] as unknown[],
    local: [] as unknown[],
    server: [] as unknown[],
    feed: [] as unknown[],
    model: null as unknown,
  };
  return {
    state,
    row: (id: string, rest: object = {}) => ({ id, mailboxId: "m", folder: "Box", ...rest }),
    engine: {
      read: () => ({ list: () => [{ id: "f", name: "Box", mailboxId: "m" }] }),
      storePageRow: (row: unknown) => row,
    },
    presented: {
      list: () => world.state.rows,
      get: (_kind: string, id: string) => world.state.rows.find((m) => (m as { id: string }).id === id),
    },
  };
});

vi.mock("../../src/engine/context.js", () => ({
  useEngine: () => world.engine,
  useDerivedVersion: () => 1,
  atStamp: (_stamp: number, value: unknown) => value,
}));
vi.mock("../../src/consent/consent-row.js", () => ({ useConsent: () => ({ foldersEnabled: true }) }));
vi.mock("../../src/reading/presented-mirror.js", () => ({ usePresented: () => world.presented }));
vi.mock("../../src/lists/older-mail.js", () => ({
  useOlderMail: () => ({ items: [], available: true, exhausted: true }),
}));
vi.mock("../../src/lists/quick-find.js", () => ({
  useQuickStore: () => ({ quickList: vi.fn() }),
  useQuickLetters: () => world.state.local,
  useFiltering: () => true,
}));
vi.mock("../../src/lists/whole-find.js", () => ({
  useWholeFind: () => ({ rows: world.state.server, local: false, done: true, loading: false }),
  WHOLE_FIND_PAGE: 50,
}));
vi.mock("../../src/folder/move.js", () => ({}));
vi.mock("../../src/lists/folders.js", () => ({ folderTailVerdict: () => null }));
vi.mock("../../src/place-list/live.js", () => ({
  usePlaceListFeed: (_args: unknown, _own: unknown, surface: unknown) => {
    world.state.feed.push(surface);
    return { list: {} };
  },
  usePlaceListKeys: () => undefined,
}));
vi.mock("../../src/folder/model.js", () => ({
  useFolderList: (input: unknown) => (world.state.model = input),
}));
vi.mock("../../src/mail-state/mail-state-binding.js", () => ({ useMailState: () => ({ mailboxes: null }) }));
vi.mock("../../src/session/day-clock.js", () => ({ useDayClock: () => new Date(Date.UTC(2026, 1, 1)) }));
vi.mock("../../src/text/format.js", () => ({ stampOver: (value: unknown) => String(value) }));

type Args = Parameters<typeof useFolderLive>[0];
type Own = Parameters<typeof useFolderLive>[1];
const args = { route: { sub: "f" }, press: { deleting: { held: new Set<string>() } }, commands: {} };
const own = { zone: "UTC", moveWords: {} };

/** Open with the field filled: what the feed was given, and the count the head would say. */
function open(): { wholeCount: number | undefined; ids: string[] } {
  renderHook(() => useFolderLive(args as unknown as Args, own as unknown as Own));
  const model = world.state.model as { wholeCount?: number };
  const feed = world.state.feed.at(-1) as readonly { id: string }[];
  return { wholeCount: model.wholeCount, ids: feed.map((m) => m.id) };
}

beforeEach(() => {
  world.state.rows.length = 0;
  world.state.feed.length = 0;
});

it("counts the letters a folder search brings into the list, past the ones the words matched", () => {
  world.state.rows.push(world.row("a"));
  world.state.local = [world.row("a")];
  world.state.server = [world.row("a"), world.row("b"), world.row("c"), world.row("b")];
  const seen = open();
  expect(seen.ids).toEqual(["a", "b", "c"]);
  expect(seen.wholeCount).toBe(3);
});

it("counts a letter the words left out when the device already holds it", () => {
  world.state.rows.push(world.row("a"), world.row("d"));
  world.state.local = [world.row("a")];
  world.state.server = [world.row("a")];
  const seen = open();
  expect(seen.ids).toEqual(["a", "d"]);
  expect(seen.wholeCount).toBe(2);
});
