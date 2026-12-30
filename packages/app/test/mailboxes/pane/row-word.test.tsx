/** @vitest-environment jsdom */
import { act, cleanup, screen } from "@testing-library/react";
import type { MailboxRow } from "@ohmail/app-logic/mailboxes/pane/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import frame from "../../../messages/frame.en.json" with { type: "json" };
import { A, M, NOW, drawPane, fakePane, ok, row } from "./support.js";

/**
 * THE MAILBOX ROW'S ONE WORD must not contradict the sentence under it: a mailbox ohmail stopped syncing says it in
 * the word too, and a sign-in the provider ended says that — it has no password to be refused.
 */
const ALLOWED = ok({ emailVerified: true, access: null });
const SINCE = "2026-11-16T08:00:00.000Z";
const sync = frame.sync as Record<string, string>;
const settle = (): Promise<void> => act(async () => {});
const rowText = (): string =>
  screen.getByRole("button", { name: new RegExp(A.replace(".", "\\.")) }).textContent ?? "";

/** The word as a phone shows it, on the sentence's own line. */
const inline = (): string | null => document.querySelector(".oh-accountrow-state")?.textContent ?? null;

/** The pane with one mailbox as the case says, opened, and the drawn row's words. */
const drawn = async (over: Partial<MailboxRow>): Promise<string> => {
  const pane = fakePane({ list: [ok([row("mbx-a", A, over)])], allowance: [ALLOWED] });
  drawPane(pane.wire, { opened: "mbx-a" });
  await settle();
  return rowText();
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("a mailbox ohmail stopped syncing says so in its word", () => {
  const halted = [
    "lease_unreadable",
    "awaiting_credentials",
    "at_capacity",
    "clock_off",
    "account_closed",
    "meta_folder_full",
    "meta_undeletable",
  ];
  for (const reason of halted) {
    it(`a ${reason} mailbox reads Not syncing beside its own sentence`, async () => {
      const text = await drawn({
        status: "connected",
        syncBlockedReason: reason,
        syncBlockedSince: SINCE,
      });
      expect(text).toContain(M.status_blocked!);
      expect(text).not.toContain(M.status_connected);
      expect(text).toContain(sync[`blocked_${reason}`]!);
      // On a phone both stand on one line: the sentence says it, and the word before it is left out.
      expect(inline()).toBeNull();
    });
  }

  it("a reason this app does not know reads Not syncing beside the generic sentence", async () => {
    const text = await drawn({
      status: "connected",
      syncBlockedReason: "a_refusal_never_heard_of",
      syncBlockedSince: SINCE,
    });
    expect(text).toContain(M.status_blocked!);
    expect(text).not.toContain(M.status_connected);
    expect(text).toContain(sync.blockedUnknown!);
  });
});

describe("the word follows the sentence's own order", () => {
  it("a mail server out of reach is an error, whatever block was there before", async () => {
    for (const reason of [
      "organizer_folders_unavailable",
      "mailbox_full",
      "provider_unavailable",
      "at_capacity",
    ]) {
      const text = await drawn({
        status: "connected",
        unreachableSince: SINCE,
        syncBlockedReason: reason,
        syncBlockedSince: SINCE,
      });
      expect(text, reason).toContain(M.status_error);
      expect(text, reason).not.toContain(M.status_connected);
      cleanup();
    }
  });

  it("a block without a reason reads Not syncing beside the generic sentence", async () => {
    const text = await drawn({ status: "connected", syncBlockedReason: null, syncBlockedSince: SINCE });
    expect(text).toContain(sync.blockedUnknown!);
    expect(text).not.toContain(M.status_connected);
  });

  it("a reason left over without its time says nothing", async () => {
    const full = { syncBlockedReason: "mailbox_full", syncBlockedSince: null };
    expect(await drawn({ ...full, status: "disabled" })).toContain(M.status_disabled);
    cleanup();
    expect(await drawn({ ...full, status: "error", errorCode: "auth" })).toContain(M.status_auth);
    cleanup();
    const text = await drawn({ ...full, syncBlockedReason: "provider_unavailable", status: "connected" });
    expect(text).toContain(M.status_connected);
    expect(text).not.toContain(M.status_provider);
  });
});

describe("a mailbox whose mail keeps arriving keeps its word", () => {
  const arriving = [
    "read_limited",
    "organizer_folders_unavailable",
    "organized_elsewhere_local",
    "organized_elsewhere_cloud",
    "organized_elsewhere_mobile",
    "organized_elsewhere_unknown",
  ];
  for (const reason of arriving) {
    it(`a ${reason} mailbox stays Connected`, async () => {
      const text = await drawn({
        status: "connected",
        syncBlockedReason: reason,
        syncBlockedSince: SINCE,
      });
      expect(text).toContain(M.status_connected);
      expect(text).not.toContain(M.status_full);
    });
  }

  it("a full mailbox keeps its word Full", async () => {
    const text = await drawn({
      status: "connected",
      syncBlockedReason: "mailbox_full",
      syncBlockedSince: SINCE,
    });
    expect(text).toContain(M.status_full);
    expect(text).not.toContain(M.status_connected);
    expect(text).toContain(sync.blocked_mailbox_full!);
    expect(inline()).toContain(M.status_full);
  });

  it("a provider outage keeps its word Provider down", async () => {
    const text = await drawn({
      status: "connected",
      syncBlockedReason: "provider_unavailable",
      syncBlockedSince: SINCE,
    });
    expect(text).toContain(M.status_provider);
    expect(text).not.toContain(M.status_connected);
  });
});

describe("a sign-in the provider ended is not a refused password", () => {
  it("the ended sign-in reads Sign-in ended", async () => {
    const text = await drawn({ status: "error", errorCode: "auth", errorDetail: "OAUTH_INVALID_GRANT" });
    expect(text).toContain(M.status_signin!);
    expect(text).not.toContain(M.status_auth);
  });

  it("a refused password still reads Password refused", async () => {
    const text = await drawn({ status: "error", errorCode: "auth", errorDetail: "ETIMEDOUT" });
    expect(text).toContain(M.status_auth);
    expect(text).not.toContain(M.status_signin!);
  });
});

describe("the words of every other state stay", () => {
  it("an erasing mailbox keeps its word", async () => {
    const text = await drawn({ erasure: { remaining: 3 } });
    expect(text).toContain(M.status_erasing);
  });

  it("a disabled mailbox keeps its word", async () => {
    const text = await drawn({ status: "disabled" });
    expect(text).toContain(M.status_disabled);
  });
});
