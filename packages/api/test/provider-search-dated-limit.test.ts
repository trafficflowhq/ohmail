import { describe, it, expect, vi } from "vitest";
import type { FolderPageItem, FolderSearchPage } from "@trafficflow/core/adapters/imap";
import type { ApiDeps } from "../src/deps.js";

const door = vi.hoisted(() => ({ pages: new Map<string, FolderSearchPage>() }));

vi.mock("../src/imap-door.js", () => ({
  IMAP_DOOR_DEADLINE_MS: 20_000,
  withinDoorBudget: vi.fn(async (_deps: unknown, boxId: string) => door.pages.get(boxId) ?? null),
}));

vi.mock("../src/folder-window.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/folder-window.js")>();
  return {
    ...actual,
    requireWindowFolders: vi.fn(async () => undefined),
    windowMailboxesOf: vi.fn(async () => [
      { id: "A", address: "a@example.test", folder: "Trash" },
      { id: "B", address: "b@example.test", folder: "Trash" },
    ]),
  };
});

import { searchServerTrash } from "../src/trash-window.js";

/** One row for the fixtures: identity comes from uid/seq, the date from the caller. */
function itemOf(uid: number, date: string | null): FolderPageItem {
  return {
    uid, seq: uid, subject: "",
    from: { name: null, address: "" },
    date, messageIdHeader: null, seen: false,
  };
}

function pageOf(items: FolderPageItem[]): FolderSearchPage {
  return { uidValidity: "1", items, truncated: false };
}

const run = async (): Promise<Awaited<ReturnType<typeof searchServerTrash>>> =>
  searchServerTrash({} as ApiDeps, "a", "invoice");

describe("trash search keeps dated hits in the last slot of a full provider search", () => {
  it("ranks an undated row behind a finite date when the cap fills", async () => {
    const a: FolderPageItem[] = [];
    for (let uid = 1; uid <= 49; uid += 1) a.push(itemOf(uid, "2026-01-01T00:00:00Z"));
    a.push(itemOf(50, null));
    door.pages.set("A", pageOf(a));
    door.pages.set("B", pageOf([itemOf(51, "1970-01-01T00:00:00Z")]));

    const answer = await run();

    expect(answer.items.map((i) => `${i.mailboxId}:${i.uid}`)).toEqual([
      ...Array.from({ length: 49 }, (_, n) => `A:${n + 1}`),
      "B:51",
    ]);
    expect(answer.truncated).toBe(true);
    for (const item of answer.items) expect("ms" in item).toBe(false);
  });

  it("ranks a one-second-before-epoch hit and equal dates against unknown dates", async () => {
    for (const undated of [null, "bad"]) {
      door.pages.set("A", pageOf([itemOf(1, undated)]));
      door.pages.set("B", pageOf([itemOf(2, "1969-12-31T23:59:59Z")]));

      const answer = await run();
      expect(answer.items.map((i) => `${i.mailboxId}:${i.uid}`)).toEqual(["B:2", "A:1"]);
      expect(answer.truncated).toBe(false);
    }

    const same = "2026-01-01T00:00:00Z";
    door.pages.set("A", pageOf([itemOf(3, same)]));
    door.pages.set("B", pageOf([itemOf(4, same)]));

    const tied = await run();
    expect(tied.items.map((i) => `${i.mailboxId}:${i.uid}`)).toEqual(["A:3", "B:4"]);
    expect(tied.truncated).toBe(false);
  });
});