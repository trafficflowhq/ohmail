import { describe, expect, it } from "vitest";
import { FOLDER_SWEEP_MS, FOLDER_SWEEP_SPREAD_MS, FolderSkip, folderKeysOf } from "../../src/adapters/folder-skip.js";
import type { FolderCursor } from "../../src/adapters/imap-types.js";

type Keys = NonNullable<ReturnType<typeof folderKeysOf>>;
const START = 1_800_000_000_000;
const keys: Keys = { uidValidity: "7", uidNext: 21, messages: 20, highestModseq: "90" };
const row: FolderCursor = { uidValidity: "7", uidNext: 21, highestModseq: "90", scanNextUid: 0, known: [] };

function skipping(mode: "shadow" | "on" = "on") {
  const state = { now: START, mode, notes: [] as string[], asked: 0 };
  const port = {
    mode: () => state.mode, note: (event: string) => { state.notes.push(event); }, now: () => state.now,
    memory: { swept: new Map<string, number>(), proofs: new Map<string, Keys>() },
  };
  let skip = new FolderSkip(port);
  return {
    state,
    /** A new connection: a new adapter, the host's memory as it was. */
    reconnect: () => { skip = new FolderSkip(port); },
    began: (folder: string) => skip.began(folder),
    ask: (
      folder: string, stated: Keys | undefined = keys, prev: FolderCursor | undefined = row,
      { poll = false, held = 20 as number | null } = {},
    ) => skip.skips(folder, stated, prev, async () => { state.asked++; return held; }, poll),
    /** This visit's read found something, and the server then states `now`. */
    finds: (folder: string, what: "arrived" | "gone" | "flagged", now: Keys | undefined) => {
      skip.found(folder, { arrived: what === "arrived", gone: what === "gone", flagged: what === "flagged" });
      if (skip.suspects.includes(folder)) skip.settle(folder, now);
      if (what === "flagged") skip.applied(folder);
      return state.notes.at(-1);
    },
    last: () => state.notes.at(-1),
  };
}

describe("a folder of a large mailbox stays closed only while nothing about it moved", () => {
  it("stays closed when the keys and the store's own count agree", async () => {
    const s = skipping();
    expect(await s.ask("Trips")).toBe(true);
    expect(s.last()).toBe("skipped");
  });

  it.each([
    ["renumbered", { uidValidity: "8" }],
    ["arrivals", { uidNext: 22 }],
    ["changed", { highestModseq: "91" }],
    ["count", { messages: 19 }],
    ["count", { messages: 21 }],
  ] as const)("opens on %s", async (reason, moved) => {
    const s = skipping();
    expect(await s.ask("Trips", { ...keys, ...moved })).toBe(false);
    expect(s.last()).toBe(reason);
  });

  it.each([
    ["no row", undefined],
    ["an import that has not read it", { ...row, uidNext: 0 }],
    ["a sweep still open", { ...row, scanNextUid: 513 }],
    ["a sweep walking down", { ...row, scanNextUid: -400 }],
    ["a row that never finished a sweep", { ...row, scanNextUid: undefined }],
    ["a renumbering still being settled", { ...row, scanResetAfter: "6:3" }],
  ] as const)("opens with %s, and never asks the store", async (_name, prev) => {
    const s = skipping();
    // `null` stands for no row at all: `undefined` would take the default.
    expect(await s.ask("Trips", keys, (prev ?? null) as FolderCursor)).toBe(false);
    expect(s.last()).toBe("unswept");
    expect(s.state.asked).toBe(0);
  });

  it("opens when the store cannot say how many letters it holds", async () => {
    const s = skipping();
    expect(await s.ask("Trips", keys, row, { held: null })).toBe(false);
    expect(s.last()).toBe("count");
  });

  it("reads a key the server left out as unknown", () => {
    const from = { uidValidity: 7n, uidNext: 21, highestModseq: 90n };
    expect(folderKeysOf(from, 20)).toEqual(keys);
    expect(folderKeysOf({ ...from, highestModseq: undefined }, 20)).toBeUndefined();
    expect(folderKeysOf({ ...from, highestModseq: 0n }, 20)).toBeUndefined();
    expect(folderKeysOf({ ...from, uidNext: undefined }, 20)).toBeUndefined();
    expect(folderKeysOf({ ...from, uidValidity: undefined }, 20)).toBeUndefined();
    expect(folderKeysOf(from, undefined)).toBeUndefined();
    expect(folderKeysOf(from, 0)).toMatchObject({ messages: 0 });
  });

  it("opens a folder whose keys are unknown", async () => {
    const s = skipping();
    const port = { mode: () => "on" as const, note: () => undefined, now: () => START, memory: { swept: new Map(), proofs: new Map() } };
    expect(await new FolderSkip(port).skips("Trips", undefined, row, async () => 20, false)).toBe(false);
    expect(s.state.asked).toBe(0);
  });
});

describe("every folder is still read whole in a bounded time", () => {
  const FOLDERS = Array.from({ length: 130 }, (_, n) => `Folder ${n}`);
  const MINUTE = 60_000;

  /**
   * Two hours of polls, a minute apart or as soon as a slow visit lets go. Each folder is met at its
   * own moment of the visit. Answers a folder's longest time between two full reads.
   */
  async function visits({ slow = 0, reconnectEvery = 0 } = {}) {
    const s = skipping();
    const at = new Map<string, number>();
    let longest = 0;
    const read: number[] = [];
    for (let poll = 0; s.state.now < START + 120 * MINUTE; poll++) {
      const started = s.state.now;
      if (reconnectEvery && poll % reconnectEvery === 0) s.reconnect();
      read.push(0);
      for (const folder of FOLDERS) {
        s.state.now += slow / FOLDERS.length;
        if (await s.ask(folder, keys, row, { poll: true })) continue;
        read[poll]!++;
        s.began(folder);
        longest = Math.max(longest, s.state.now - (at.get(folder) ?? s.state.now));
        at.set(folder, s.state.now);
      }
      s.state.now = Math.max(s.state.now, started + MINUTE);
    }
    for (const last of at.values()) longest = Math.max(longest, s.state.now - last);
    return { longest, first: read[0]!, busiest: Math.max(...read.slice(1)) };
  }

  it.each([
    ["short visits", {}],
    ["visits of a minute and a half", { slow: 90_000 }],
    ["a new connection for every visit", { reconnectEvery: 1 }],
  ])("within fifteen minutes with %s", async (_name, how) => {
    const { longest, first, busiest } = await visits(how);
    expect(longest).toBeLessThanOrEqual(15 * MINUTE);
    // A process that has read nothing yet reads everything once; from then on the reads are spread.
    expect(first).toBe(FOLDERS.length);
    expect(busiest).toBeLessThan(FOLDERS.length * 0.6);
  });

  it("begins no read outside a poll", async () => {
    const s = skipping();
    expect(await s.ask("INBOX")).toBe(true);
    expect(await s.ask("INBOX", keys, row, { poll: true })).toBe(false);
    expect(s.last()).toBe("due");
  });

  it("spreads the turns over less than the time it promises", () => {
    expect(FOLDER_SWEEP_SPREAD_MS).toBeLessThan(FOLDER_SWEEP_MS);
  });
});

describe("the short cut checks itself", () => {
  const judged = async (mode: "shadow" | "on" = "shadow") => {
    const s = skipping(mode);
    expect(await s.ask("Trips", keys, row, { poll: true })).toBe(false);
    return s;
  };

  it("counts in shadow and never leaves a folder closed", async () => {
    const s = await judged();
    expect(s.state.notes).toEqual(["same"]);
  });

  it.each([
    ["a read mark the counter never told", "flagged", keys, "missed"],
    ["a read mark the counter tells now", "flagged", { ...keys, highestModseq: "91" }, "raced"],
    ["a read mark beside an arrival", "flagged", { ...keys, highestModseq: "92", uidNext: 22, messages: 21 }, "unresolved"],
    ["a new letter UIDNEXT never told", "arrived", { ...keys, highestModseq: "91" }, "missed"],
    ["a new letter UIDNEXT tells now", "arrived", { ...keys, highestModseq: "91", uidNext: 22, messages: 21 }, "raced"],
    ["a letter gone that the count never told", "gone", { ...keys, highestModseq: "91" }, "missed"],
    ["a letter gone that the count tells now", "gone", { ...keys, messages: 19 }, "raced"],
    ["a letter gone beside an arrival", "gone", { ...keys, uidNext: 22, messages: 20 }, "unresolved"],
    ["any find the server then says nothing about", "flagged", undefined, "unresolved"],
  ] as const)("%s", async (_name, what, now, verdict) => {
    const s = await judged();
    expect(s.finds("Trips", what, now)).toBe(verdict);
  });

  it("says nothing of a read mark the store already had, nor of a folder it would have opened", async () => {
    const s = await judged();
    await s.ask("Beta", { ...keys, uidNext: 22 }, row, { poll: true });
    s.finds("Beta", "arrived", keys);
    expect(s.state.notes).toEqual(["same", "arrivals"]);
  });

  it("holds a sweep of many windows to the answer it began under, over a reconnect", async () => {
    const s = await judged();
    s.reconnect();
    await s.ask("Trips", keys, { ...row, scanNextUid: 513 });
    expect(s.finds("Trips", "flagged", keys)).toBe("missed");
  });

  it("asks a folder again at the next poll when the question stayed open", async () => {
    const s = await judged("on");
    s.began("Trips");
    expect(await s.ask("Trips", keys, row, { poll: true })).toBe(true);
    s.state.now += FOLDER_SWEEP_MS;
    await s.ask("Trips", keys, row, { poll: true });
    s.began("Trips");
    s.finds("Trips", "arrived", undefined);
    expect(await s.ask("Trips", keys, row, { poll: true })).toBe(false);
  });
});
