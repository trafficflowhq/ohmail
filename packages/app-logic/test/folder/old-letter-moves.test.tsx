/** @vitest-environment jsdom */
/**
 * A MOVE OF AN OLD LETTER THE LIST STILL DRAWS. Four presses of "Load older mail" put more letters on screen than the
 * page cache holds, and the first page loaded leaves it. Its letters stay on screen, and the row's Move closed its menu,
 * left the letter where it was and said nothing. Here the real engine and the folder's real list.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryMirrorStore, OhmailEngine, type EngineAdapter, type SyncChange } from "@ohmail/client-engine";
import type { EngineMessage, EngineMutation, FolderEntity } from "@ohmail/wire";
import { useFolderLive } from "../../src/folder/live.js";

const AT = "2026-01-15T12:00:00.000Z";

const world = vi.hoisted(() => ({
  engine: null as unknown,
  model: null as unknown,
  sent: [] as EngineMutation[],
  said: [] as string[],
  feed: [] as SyncChange[],
  version: 1,
}));

vi.mock("../../src/engine/context.js", () => ({
  useEngine: () => world.engine,
  useDerivedVersion: () => world.version,
  atStamp: (_stamp: number, value: unknown) => value,
  useSyncStatus: () => ({ bootstrapping: false }),
}));
vi.mock("../../src/consent/consent-row.js", () => ({ useConsent: () => ({ foldersEnabled: true }) }));
vi.mock("../../src/reading/presented-mirror.js", () => ({
  usePresented: () => ({
    list: (type: string) => (world.engine as OhmailEngine).read().list(type),
    get: (type: string, id: string) => (world.engine as OhmailEngine).read().get(type, id),
  }),
}));
vi.mock("../../src/mail-state/mail-state-binding.js", () => ({
  useMailState: () => ({
    mailboxes: [{ id: "mb", junkFolder: "Junk" }],
    mail: { settled: true, owed: false },
  }),
}));
vi.mock("../../src/place-list/live.js", () => ({
  usePlaceListFeed: () => ({ list: {}, settled: true, owed: false }),
  usePlaceListKeys: () => undefined,
}));
vi.mock("../../src/folder/model.js", () => ({
  useFolderList: (input: unknown) => {
    world.model = input;
    return input;
  },
}));
vi.mock("../../src/lists/quick-find.js", () => ({
  useFiltering: () => false,
  useQuickLetters: () => [],
  useQuickStore: () => ({ quickList: () => undefined }),
}));
vi.mock("../../src/lists/whole-find.js", () => ({
  useWholeFind: () => ({ rows: [], local: true, done: true, loading: false, more: null }),
  WHOLE_FIND_PAGE: 50,
}));
vi.mock("../../src/session/day-clock.js", () => ({ useDayClock: () => new Date(Date.UTC(2026, 0, 15)) }));
vi.mock("../../src/text/format.js", () => ({ stampOver: (value: unknown) => value }));

const letter = (id: string, date: string): EngineMessage =>
  ({
    id,
    accountId: "acct",
    mailboxId: "mb",
    threadId: null,
    messageIdHeader: null,
    subject: `Letter ${id}`,
    from: { name: null, address: "old-pen-pal@example.test" },
    to: [],
    cc: [],
    date,
    folder: "Workshops",
    snippet: "snippet",
    unread: false,
    hasAttachments: false,
    attachmentCount: 0,
    sensitivity: {
      sensitive: false,
      category: null,
      no_ai: false,
      no_forward: false,
      no_kb: false,
      priority: false,
    },
    triage: null,
    labels: [],
    remoteContent: "none",
    updatedAt: date,
  }) as unknown as EngineMessage;

/** Four pages of fifty, newest first: a cache of 150 rows lets the first one go on the fourth. */
const PAGES: Record<string, { items: EngineMessage[]; nextCursor: string | null }> = {
  start: {
    items: Array.from({ length: 50 }, (_, i) =>
      letter(`p1-${String(i).padStart(2, "0")}`, "2025-12-10T09:00:00.000Z"),
    ),
    nextCursor: "c2",
  },
  c2: {
    items: Array.from({ length: 50 }, (_, i) =>
      letter(`p2-${String(i).padStart(2, "0")}`, "2025-09-10T09:00:00.000Z"),
    ),
    nextCursor: "c3",
  },
  c3: {
    items: Array.from({ length: 50 }, (_, i) =>
      letter(`p3-${String(i).padStart(2, "0")}`, "2025-06-10T09:00:00.000Z"),
    ),
    nextCursor: "c4",
  },
  c4: {
    items: Array.from({ length: 50 }, (_, i) =>
      letter(`p4-${String(i).padStart(2, "0")}`, "2025-03-10T09:00:00.000Z"),
    ),
    nextCursor: null,
  },
};

const adapter: EngineAdapter = {
  sync: async () => ({
    changes: { creates: [], updates: world.feed.splice(0), moves: [], deletes: [] },
    cursor: "AQ",
    hasMore: false,
    serverTime: AT,
  }),
  mutate: async () => {
    throw new Error("the engine's own door must not run: the press goes through the seam");
  },
  withdrawSend: async () => ({ outcome: "unsupported" as const }),
  fetchBody: async () => null,
  listMessages: async (_view: unknown, opts?: { cursor?: string | null }) => {
    const page = PAGES[opts?.cursor ?? "start"]!;
    return { items: page.items, nextCursor: page.nextCursor };
  },
} as unknown as EngineAdapter;

const WORDS = {
  moved: (name: string) => `Moved to ${name}.`,
  outdated: (by: string) => `${by} runs an older ohmail: update it there to move into folders.`,
  outdatedUnknown: () => "The install that organizes this mailbox runs an older ohmail: update it there.",
  nobody: () => "Nothing organizes this mailbox.",
  elsewhere: (by: string) => `${by} organizes this mailbox, so this move is made there.`,
  gone: (name: string) => `“${name}” is no longer on your mail server.`,
  busy: (name: string) => `“${name}” is being changed. Try again in a moment.`,
  making: (name: string) => `Moving to “${name}” once it’s made…`,
  notMade: (name: string) => `Nothing moved — “${name}” isn’t made yet.`,
  cannot: (name: string) => `This letter can't move to “${name}”.`,
  refused: () => "That didn't go through.",
  queued: (holder: string | null) => `Waiting for ${holder ?? "the organizer"}.`,
  waitingGone: (name: string) => `Not moved: the mailbox no longer lists “${name}”.`,
  waitingLetterGone: () => "Not moved: the message is no longer there.",
  waitingUnreadable: () => "Not moved: the organizer couldn't read the move.",
};

type Model = {
  older: { loadMore: () => void; items: EngineMessage[] };
  tail: EngineMessage[];
  move: {
    into: (m: EngineMessage) => { folder: FolderEntity }[];
    send: (source: string, m: EngineMessage, folder: FolderEntity) => void;
  };
};
const model = (): Model => world.model as Model;

const TO = { id: "f2", name: "Clients", mailboxId: "mb", mailbox: "mila@ex.example" } as FolderEntity;

const args = {
  scope: "acct-1",
  route: { place: "folder", sub: "f1" },
  commands: { open: () => undefined, go: () => undefined },
  plan: { columns: 2, rail: "rail" },
  press: {
    deleting: { held: new Set<string>() },
    dispatchPress: async (m: EngineMutation) => {
      world.sent.push(m);
      return { kind: "applied" } as const;
    },
    fileAndRefresh: <T,>(dispatch: Promise<T>): Promise<T> => dispatch,
    toastWithUndo: (sentence: string) => world.said.push(sentence),
  },
  report: (sentence: string) => world.said.push(sentence),
  entered: { letter: null, taken: () => undefined },
};
const own = { zone: "UTC", moveWords: WORDS };

let drawAgain: () => void;

beforeEach(async () => {
  world.feed = [];
  world.version = 3;
  world.sent = [];
  world.said = [];
  world.model = null;
  const store = new MemoryMirrorStore();
  await store.applyChanges([
    {
      type: "folder",
      op: "create",
      id: "f1",
      seq: 1,
      updatedAt: AT,
      entity: { id: "f1", mailboxId: "mb", name: "Workshops" },
    },
    { type: "folder", op: "create", id: "f2", seq: 2, updatedAt: AT, entity: TO },
    {
      type: "message",
      op: "create",
      id: "new",
      seq: 3,
      updatedAt: AT,
      entity: { ...letter("new", AT), folder: "INBOX" },
    },
  ] as SyncChange[]);
  world.engine = new OhmailEngine({
    adapter,
    store,
    storePolicy: { mode: "windowed", days: 30, minRows: 1 },
    now: () => new Date(AT),
  });
  drawAgain = renderHook(() => useFolderLive(args as never, own as never)).rerender;
});

/** Press "Load older mail" until the tail holds `needed` rows (the mount probe already pressed once). */
async function loadPages(needed: number): Promise<Model> {
  for (let guard = 0; guard < 8; guard++) {
    const m = model();
    if (m.tail.length >= needed) return m;
    await act(async () => {
      m.older.loadMore();
    });
  }
  return model();
}

describe("the Move of an old letter the folder's list still draws", () => {
  it.each([
    ["whose page is still held", "p2-00"],
    ["whose page has left the cache", "p1-00"],
  ])("moves a letter %s, and says so", async (_, id) => {
    const m = await loadPages(200);
    const row = m.tail.find((r) => r.id === id);
    expect(row, "the letter is on screen").toBeDefined();
    m.move.send("f1", row!, TO);
    await act(async () => {
      await Promise.resolve();
    });
    expect(world.sent).toEqual([{ kind: "move", messageId: id, folder: "Clients" }]);
    expect(world.said).toEqual(["Moved to Clients."]);
  });

  it("is offered no folder until its mailbox is known: which of them is Junk is that mailbox's word", async () => {
    const m = await loadPages(200);
    const row = m.tail.find((r) => r.id === "p1-00")!;
    expect(m.move.into(row).map((to) => to.folder.name)).toEqual(["Clients"]);
    expect(m.move.into({ ...row, mailboxId: "not told yet" })).toEqual([]);
  });

  it("leaves the list when another device moves it, and is back when it is moved back", async () => {
    await loadPages(200);
    const first = PAGES.start!.items[0]!;
    const listed = () => model().tail.some((r) => r.id === first.id);
    /** The other device's move, told by the next sync; the window keeps no letter this old. */
    const told = async (folder: string, updatedAt: string) => {
      const entity = { ...first, folder, updatedAt };
      world.feed.push({
        type: "message",
        op: "update",
        id: first.id,
        seq: ++world.version,
        updatedAt,
        entity,
      } as SyncChange);
      await act(async () => {
        await (world.engine as OhmailEngine).syncOnce();
      });
      expect((world.engine as OhmailEngine).read().get("message", first.id)).toBeUndefined();
      drawAgain();
    };
    expect(listed()).toBe(true);
    await told("Clients", "2026-01-15T12:01:00.000Z");
    expect(listed()).toBe(false);
    await told("Workshops", "2026-01-15T12:02:00.000Z");
    expect(listed()).toBe(true);
  });
});
