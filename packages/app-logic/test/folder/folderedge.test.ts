/** @vitest-environment jsdom */
/**
 * THE BOUNDARY UNDER A FOLDER'S LETTERS: the walk that finds the oldest row reads each letter's arrival once, and the
 * key it hands the older-mail hook still names the oldest letter — the smaller id where two share an arrival.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useFolderLive } from "../../src/folder/live.js";

const world = vi.hoisted(() => {
  const state = { reads: 0, rows: [] as unknown[], below: [] as unknown[] };
  /* Every read of a letter's arrival counts: the walk may take one per letter, and the key one more. */
  const row = (id: string, at: string | null) => ({
    id,
    mailboxId: "m",
    folder: "Box",
    get sortAt(): string | null {
      state.reads += 1;
      return at;
    },
  });
  return {
    state,
    row,
    clock: new Date(Date.UTC(2026, 1, 1)),
    engine: { read: () => ({ list: () => [{ id: "f", name: "Box", mailboxId: "m" }] }) },
    presented: { list: () => state.rows },
    quickList: vi.fn(),
    record: vi.fn((below: unknown) => {
      state.below.push(below);
      return { items: [], available: false };
    }),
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
  useOlderMail: (...call: unknown[]) => world.record(call[4]),
}));
vi.mock("../../src/lists/quick-find.js", () => ({
  useQuickStore: () => ({ quickList: world.quickList }),
  useQuickLetters: () => [],
  useFiltering: () => false,
}));
vi.mock("../../src/lists/whole-find.js", () => ({
  useWholeFind: () => ({ rows: [], local: true }),
  WHOLE_FIND_PAGE: 50,
}));
vi.mock("../../src/folder/move.js", () => ({}));
vi.mock("../../src/lists/folders.js", () => ({ folderTailVerdict: () => null }));
vi.mock("../../src/place-list/live.js", () => ({
  usePlaceListFeed: () => ({ list: {} }),
  usePlaceListKeys: () => undefined,
}));
vi.mock("../../src/folder/model.js", () => ({ useFolderList: (input: unknown) => input }));
vi.mock("../../src/mail-state/mail-state-binding.js", () => ({ useMailState: () => ({ mailboxes: null }) }));
vi.mock("../../src/session/day-clock.js", () => ({ useDayClock: () => world.clock }));
vi.mock("../../src/text/format.js", () => ({ stampOver: (value: unknown) => String(value) }));

type Args = Parameters<typeof useFolderLive>[0];
type Own = Parameters<typeof useFolderLive>[1];
const args = { route: { sub: "f" }, press: { deleting: { held: new Set<string>() } }, commands: {} };
const own = { zone: "UTC", moveWords: {} };

function open(): void {
  renderHook(() => useFolderLive(args as unknown as Args, own as unknown as Own));
}

beforeEach(() => {
  world.state.reads = 0;
  world.state.rows.length = 0;
  world.state.below.length = 0;
});

it("takes one read per letter and keeps the oldest as the boundary", () => {
  const first = new Date(Date.UTC(2026, 1, 1)).toISOString();
  const later = new Date(Date.UTC(2026, 1, 2)).toISOString();
  world.state.rows.push(world.row("z", first), world.row("b", later), world.row("a", first));
  open();
  expect(world.state.below.at(-1)).toEqual({ date: first, id: "a" });
  expect(world.state.reads).toBeLessThanOrEqual(4);
});

it("holds no boundary while the folder holds no letter", () => {
  open();
  expect(world.state.below.at(-1)).toBeUndefined();
});
