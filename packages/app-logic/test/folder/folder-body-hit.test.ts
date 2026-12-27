/** @vitest-environment jsdom */
/**
 * BODY WORDS UNDER A FOLDER'S FIELD: a letter the server finds whose subject and preview never say the word still
 * joins the found list when the folder already shows its preview; a server hit whose newest row left stays out.
 */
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
    row: (id: string, folder: string, rest: object = {}) => ({ id, mailboxId: "m", folder, ...rest }),
    engine: { read: () => ({ list: () => [{ id: "f", name: "Box", mailboxId: "m" }] }) },
    presented: {
      list: () => state.rows,
      get: (_kind: string, id: string) => state.rows.find((m) => (m as { id: string }).id === id),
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

/** Open with the field filled; exactly one letter — the one kept — stands in the model and on the action surface. */
function open(keep: unknown): void {
  renderHook(() => useFolderLive(args as unknown as Args, own as unknown as Own));
  const model = world.state.model as { messages: readonly unknown[] };
  const feed = world.state.feed.at(-1) as readonly unknown[];
  expect(model.messages).toHaveLength(1);
  expect(model.messages[0]).toBe(keep);
  expect(feed).toHaveLength(1);
  expect(feed[0]).toBe(keep);
}

beforeEach(() => {
  world.state.rows.length = 0;
  world.state.feed.length = 0;
});

it("shows a body hit even when the folder already shows its preview", () => {
  const x = world.row("x", "Box", { subject: "Ticket", snippet: "See details", unread: true });
  world.state.rows.push(x);
  world.state.server = [{ ...x, unread: false }];
  open(x);
});

it("keeps a local match once and leaves out a server hit whose newest row left the folder", () => {
  const x = world.row("x", "Box", { subject: "Ticket", snippet: "See details", unread: true });
  const y = world.row("y", "Other");
  world.state.rows.push(x, y);
  world.state.local = [x];
  world.state.server = [world.row("x", "Box", { unread: false }), world.row("y", "Box")];
  open(x);
});
