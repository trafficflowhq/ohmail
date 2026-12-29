/** @vitest-environment jsdom */
/**
 * The mailboxes pane's menu summary when the service paused a mailbox with a reason this version cannot name: the
 * block time arrives with the reason narrowed to null, so the row is still blocked and never connected.
 */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NONE } from "../../../src/host/index.js";
import { mailboxesPane, type PaneMailState } from "../../../src/mailboxes/pane/pane.js";

vi.mock("../../../src/text/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/text/index.js")>();
  return {
    ...actual,
    useLocale: () => "en",
    useText: () => (key: string) => key,
  };
});

type MailboxFacts = NonNullable<PaneMailState["mailboxes"]>[number];

function summaryOf(row: MailboxFacts) {
  const pane = mailboxesPane({
    factor: NONE,
    calendar: NONE,
    mailState: () => ({ state: { key: "blocked" }, refresh: () => undefined, mailboxes: [row] }),
  });
  return renderHook(() => pane.useSummary!()).result.current;
}

const paused = {
  status: "connected",
  displayName: "Studio",
  syncBlockedReason: null,
  syncBlockedSince: "2026-12-28T09:00:00Z",
} satisfies MailboxFacts;

describe("the mailboxes pane's menu summary over a paused mailbox with no nameable reason", () => {
  afterEach(cleanup);

  it("a mailbox paused after an earlier check is not called connected", () => {
    const summary = summaryOf({ ...paused, lastSyncAt: "2026-12-28T08:00:00Z" });
    expect(summary?.count).toBe("1");
    expect(summary?.detail).toBe("Studio");
    expect(summary?.value).toBeUndefined();
  });

  it("the same mailbox before a first check is not called connecting", () => {
    const summary = summaryOf({ ...paused, lastSyncAt: null });
    expect(summary?.count).toBe("1");
    expect(summary?.detail).toBe("Studio");
    expect(summary?.value).toBeUndefined();
  });

  it("with the block time cleared and its last good check intact it is called connected", () => {
    const summary = summaryOf({
      ...paused,
      syncBlockedSince: null,
      lastSyncAt: "2026-12-28T08:00:00Z",
    });
    expect(summary?.value).toBe("mailboxConnected");
  });
});
