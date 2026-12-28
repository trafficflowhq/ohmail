import { describe, expect, it } from "vitest";
import { rowStateOf, type RowContext } from "../../../src/mailboxes/pane/said.js";
import { stampsOf } from "../../../src/mailboxes/pane/stamps.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";

/**
 * A mailbox whose first import has already put mail on disk is not an empty mailbox: the row must say the reading
 * is under way, never "no mail yet". Only a mailbox with nothing in it yet keeps the no-mail-yet sentence.
 */
const CTX: RowContext = {
  now: Date.UTC(2026, 11, 28, 9),
  stamps: stampsOf("en", "UTC", "now"),
  say: (said) => said.key,
  figure: (n: number) => String(n),
  filer: "server",
  queued: false,
  importingSole: false,
};

function rowWith(count: number): MailboxRow {
  return {
    id: "mbx-a",
    address: "someone@example.com",
    status: "connected",
    provider: "generic",
    createdAt: "2026-12-28T08:58:00Z",
    lastSyncAt: null,
    initialImportCompletedAt: null,
    messageCount: count,
  } as unknown as MailboxRow;
}

describe("the first import count beside the wait", () => {
  it("a mailbox already holding mail says the reading is under way, not that there is no mail yet", () => {
    expect(rowStateOf(rowWith(12), CTX)).toEqual({ kind: "wait", text: "syncRunning" });
  });

  it("an empty mailbox keeps the no-mail-yet sentence", () => {
    expect(rowStateOf(rowWith(0), CTX)).toEqual({ kind: "wait", text: "syncFirstPending" });
  });
});
