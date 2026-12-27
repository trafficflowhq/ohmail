/** @vitest-environment jsdom */
/** AFTER A MOVE, UNDER THE LIST'S WORDS: the store's newest word, never the server's stale row, stands for a hit. */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useFolderLive } from "../../src/folder/live.js";

const world = vi.hoisted(() => {
  const state = {
    server: [] as unknown[],
    pages: new Map<string, unknown>(),
    feed: [] as unknown[],
    model: null as unknown,
  };
  return {
    state,
    row: (id: string, folder: string, rest: object = {}) => ({ id, mailboxId: "m", folder, ...rest }),
    engine: {
      read: () => ({ list: () => [{ id: "f", name: "Box", mailboxId: "m" }] }),
      storePageRow: (item: { id: string }) => state.pages.get(item.id) ?? item,
    },
  };
});

vi.mock("../../src/engine/context.js", () => ({
  useEngine: () => world.engine,
  useDerivedVersion: () => 1,
  atStamp: (_stamp: number, value: unknown) => value,
}));
vi.mock("../../src/consent/consent-row.js", () => ({ useConsent: () => ({ foldersEnabled: true }) }));
vi.mock("../../src/reading/presented-mirror.js", () => ({
  usePresented: () => ({ list: () => [], get: () => undefined }),
}));
vi.mock("../../src/lists/older-mail.js", () => ({
  useOlderMail: () => ({ items: [], available: true, exhausted: true }),
}));
vi.mock("../../src/lists/quick-find.js", () => ({
  useQuickStore: () => ({ quickList: vi.fn() }),
  useQuickLetters: () => [] as unknown[],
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
vi.mock("../../src/folder/model.js", () => ({ useFolderList: (i: unknown) => (world.state.model = i) }));
vi.mock("../../src/mail-state/mail-state-binding.js", () => ({ useMailState: () => ({ mailboxes: null }) }));
vi.mock("../../src/session/day-clock.js", () => ({ useDayClock: () => new Date(Date.UTC(2026, 1, 1)) }));
vi.mock("../../src/text/format.js", () => ({ stampOver: (value: unknown) => String(value) }));
type Args = Parameters<typeof useFolderLive>[0];
type Own = Parameters<typeof useFolderLive>[1];
const args = { route: { sub: "f" }, press: { deleting: { held: new Set<string>() } }, commands: {} };
const own = { zone: "UTC", moveWords: {} };

/** Three server hits, all unread in Box; nothing held on the device: one moved out, one read elsewhere, one as-is. */
function plant() {
  const moved = world.row("moved-one", "Box", { unread: true });
  const read = world.row("read-one", "Box", { unread: true });
  const same = world.row("same-one", "Box", { unread: true });
  world.state.pages.set("moved-one", { ...moved, folder: "Other" });
  world.state.pages.set("read-one", { ...read, unread: false });
  world.state.server = [moved, read, same];
  renderHook(() => useFolderLive(args as unknown as Args, own as unknown as Own));
  return { moved, read, same };
}

beforeEach(() => {
  world.state.server.length = 0;
  world.state.feed.length = 0;
  world.state.pages.clear();
});

it("drops the moved hit and takes the store's read flag on both surfaces", () => {
  const { same } = plant();
  const storedRead = world.state.pages.get("read-one") as { unread: boolean };
  const model = world.state.model as { messages: readonly unknown[] };
  const feed = world.state.feed.at(-1) as readonly unknown[];
  for (const list of [model.messages, feed]) {
    expect(list).toHaveLength(2);
    expect(list[0]).toBe(storedRead);
    expect((list[0] as { unread: boolean }).unread).toBe(false);
    expect(list[1]).toBe(same);
    expect((list[1] as { unread: boolean }).unread).toBe(true);
  }
});
it("leaves the server's own rows untouched", () => {
  const { moved, read, same } = plant();
  expect(world.state.server).toEqual([moved, read, same]);
  expect(world.state.server.map((r) => (r as { unread: boolean }).unread)).toEqual([true, true, true]);
});
