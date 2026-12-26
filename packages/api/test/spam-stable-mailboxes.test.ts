import { describe, it, expect, vi } from "vitest";
import type { FolderPage } from "@trafficflow/core/adapters/imap";
import type { ApiDeps } from "../src/deps.js";
import { listJunk } from "../src/junk-window.js";

/** Shared state between the mocked door and the tests: which id is slow, and when it is released. */
const control = vi.hoisted(() => ({
  slowId: "",
  gate: Promise.resolve(),
  release: () => {},
  dates: {} as Record<string, string>,
}));

vi.mock("../src/imap-door.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/imap-door.js")>();
  const pageOf = (boxId: string): FolderPage => ({
    uidValidity: "1", total: 1, nextBeforeSeq: null,
    items: [{
      uid: 1, seq: 1, subject: "", from: { name: null, address: "" },
      date: control.dates[boxId]!, messageIdHeader: null, seen: false,
    }],
  });
  return {
    ...actual,
    withinDoorBudget: async (
      _deps: unknown, boxId: string,
      work: (adapter: { listFolderPage: () => Promise<FolderPage> }) => Promise<FolderPage | null>,
    ) =>
      work({
        listFolderPage: async () => {
          if (boxId === control.slowId) {
            await control.gate;
          } else {
            queueMicrotask(() => control.release());
          }
          return pageOf(boxId);
        },
      }),
  } as unknown as typeof import("../src/imap-door.js");
});

vi.mock("../src/folder-window.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/folder-window.js")>();
  return {
    ...actual,
    requireWindowFolders: async () => undefined,
    windowMailboxesOf: async () => [
      { id: "a", address: "", folder: "Spam" },
      { id: "b", address: "", folder: "Spam" },
    ],
  } as unknown as typeof import("../src/folder-window.js");
});

function fakeDeps(): ApiDeps {
  return {
    db: { select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }) },
  } as unknown as ApiDeps;
}

/** Create the slow id's promise and its release before each call. */
function arm(slowId: string): void {
  let release!: () => void;
  control.gate = new Promise<void>((resolve) => { release = resolve; });
  control.release = release;
  control.slowId = slowId;
}

describe("junk window mailbox order", () => {
  it("keeps the same standing order for two equal-dated letters whichever server answers last", async () => {
    control.dates = { a: "2026-01-01T00:00:00Z", b: "2026-01-01T00:00:00Z" };
    for (const slowId of ["a", "b"]) {
      arm(slowId);
      const page = await listJunk(fakeDeps(), "x");
      expect(page.items.map((i) => i.mailboxId)).toEqual(["a", "b"]);
    }
  });

  it("lets a newer letter lead and mints no cursor when both lanes drain", async () => {
    control.dates = { a: "2026-01-01T00:00:00Z", b: "2026-01-02T00:00:00Z" };
    arm("b");
    const page = await listJunk(fakeDeps(), "x");
    expect(page.items.map((i) => i.mailboxId)).toEqual(["b", "a"]);
    expect(page.nextCursor).toBeNull();
  });
});