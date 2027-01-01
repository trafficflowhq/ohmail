import { expect, it } from "vitest";
import { rowWord } from "../../../src/mailboxes/pane/rows.js";
import { rowStateOf, type RowContext } from "../../../src/mailboxes/pane/said.js";
import { stampsOf } from "../../../src/mailboxes/pane/stamps.js";
import type { MailboxRow } from "../../../src/mailboxes/pane/types.js";

/** A limit that leaves the mail arriving reads "Connected": its time is when it began, not since when it fails. */
const CTX: RowContext = {
  now: Date.UTC(2026, 11, 28, 9),
  stamps: stampsOf("en", "UTC", "now"),
  say: (said) => said.key,
  figure: (n: number) => String(n),
  filer: "server",
  queued: false,
  importingSole: false,
};
const row = (more: object): MailboxRow =>
  ({
    id: "mbx-a",
    address: "someone@example.com",
    status: "connected",
    provider: "generic",
    syncBlockedSince: "2026-12-27T08:00:00Z",
    ...more,
  }) as unknown as MailboxRow;
const said = (more: object) => {
  const facts = row(more);
  return [rowWord(facts), (rowStateOf(facts, CTX) as { title?: string }).title];
};

it("says since when a mailbox is limited, and failing only where its mail stands still", () => {
  for (const syncBlockedReason of ["organizer_folders_unavailable", "read_limited"])
    expect(said({ syncBlockedReason }), syncBlockedReason).toEqual(["status_connected", "limitedSince"]);
  for (const syncBlockedReason of ["at_capacity", "clock_off", "a_reason_of_tomorrow", null])
    expect(said({ syncBlockedReason }), String(syncBlockedReason)).toEqual(["status_blocked", "errSince"]);
});

it("keeps failing for a mail server that cannot be reached, whatever limit stands beside it", () => {
  const facts = { syncBlockedReason: "read_limited", unreachableSince: "2026-12-28T08:00:00Z" };
  expect(said(facts)[1]).toBe("errSince");
});
