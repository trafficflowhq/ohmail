import type { EngineMessage, Folder } from "@ohmail/wire";
import { canonicalDestination } from "@trafficflow/core/folder-name";
import { describe, expect, it, vi } from "vitest";
import { mutationEffects, type MutationEffect } from "../src/mutations.js";

/**
 * LEAVING A LONG NEWS LIST AFTER READING MANY CARDS. The id list rides the glance's mutation, and a
 * per-row `includes` scan turns the leave into a scan per feed row. One Set of the ids must do the
 * same job with one lookup each — and the very same effects: the feed's original order, duplicates
 * and unknown ids dropped, an empty list marking nothing, and the unread fallback untouched.
 */

const STAMP = "2026-10-09T12:00:00.000Z";

function msg(index: number, folder: string): EngineMessage {
  const id = `r${index}`;
  const date = `2026-10-09T09:${String(index).padStart(2, "0")}:00.000Z`;
  return {
    id, accountId: "acct", mailboxId: "mb", threadId: null, messageIdHeader: null,
    subject: `Subject ${id}`, from: { name: null, address: `${id}@example.com` }, to: [], cc: [],
    date, folder: folder as Folder, snippet: `snippet ${id}`, unread: index % 2 === 1,
    hasAttachments: false, attachmentCount: 0,
    sensitivity: { sensitive: false, category: null, no_ai: false, no_forward: false, no_kb: false, priority: false },
    triage: null, labels: [], remoteContent: "none", updatedAt: date,
  };
}

/** Twelve rows: r0, r4 and r8 in INBOX, the rest alternating the two News spellings, odd rows unread. */
function rowsOf(): EngineMessage[] {
  return Array.from({ length: 12 }, (_, i) =>
    msg(i, i === 0 || i === 4 || i === 8 ? "INBOX" : i % 2 === 0 ? "ohmail/Reads" : "ohmail/News"),
  );
}

function readerOf(rows: EngineMessage[]) {
  return {
    list: <T>(_kind: string) => rows as unknown as T[],
    get: <T>(_kind: string, _id: string) => undefined as unknown as T | undefined,
  };
}

const ctx = { now: () => new Date(STAMP), uuid: () => "u" };

function seen(rows: EngineMessage[], ids: string[] | undefined): MutationEffect[] {
  const m = ids === undefined
    ? { kind: "feed_mark_seen", view: "reads" }
    : { kind: "feed_mark_seen", view: "reads", messageIds: ids };
  return mutationEffects(readerOf(rows) as never, m as never, ctx);
}

describe("the leave with many cards read", () => {
  it("the ids ask membership once per feed row: same effects as a plain filter, and includes never runs", () => {
    const rows = rowsOf();
    const ids = ["r9", "r4", "r1", "r9", "missing", "r2"];
    const spy = vi.spyOn(ids, "includes");
    const effects = seen(rows, ids);
    // The independent answer: an array filter over the original rows with a plain, unspied copy.
    const plain = [...ids];
    const expected = rows
      .filter((m) => canonicalDestination(m.folder) === "ohmail/News")
      .filter((m) => plain.includes(m.id))
      .map((m) => ({ type: "message", id: m.id, entity: { ...m, unread: false, lastReadAt: STAMP, updatedAt: STAMP } }));
    expect(effects).toEqual(expected);
    expect(effects.map((e) => e.id)).toEqual(["r1", "r2", "r9"]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("an empty id list marks nothing, and omitted ids fall back to exactly the unread feed rows in order", () => {
    const rows = rowsOf();
    expect(seen(rows, [])).toEqual([]);
    const fallback = seen(rows, undefined);
    expect(fallback.map((e) => e.id)).toEqual(["r1", "r3", "r5", "r7", "r9", "r11"]);
  });
});
