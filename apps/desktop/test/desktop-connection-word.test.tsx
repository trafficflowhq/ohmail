/** @vitest-environment jsdom */
import { act, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailboxFacts } from "@ohmail/app-logic/mail-state/mail-state";
import type { EngineStatus } from "../src/bridge-fetch.js";
import { clockOf } from "@ohmail/app-logic/text/format";
import { FACTS_POLL_MS } from "@ohmail/app-logic/mail-state/mail-state-binding";
import { SYNC_FAILURE_STREAK } from "@ohmail/app-logic/session/sync-scheduler";
import { cleanInstallPane, mountInstallPane } from "./_install-pane.js";

/**
 * SETTINGS → THIS COMPUTER, CONNECTION ROW: the desktop on its own answered "Unknown" while a
 * mailbox was connected and syncing minutes ago. A roster that answered, holds a mailbox and has
 * none out of reach reports "Reachable" at the newest sync time, the way the Cloud door reports
 * its own session.
 */

const row = (id: string, address: string, over: Partial<MailboxFacts> = {}): MailboxFacts => ({
  id,
  address,
  status: "connected",
  errorCode: null,
  disabledReason: null,
  syncBlockedReason: null,
  syncBlockedSince: null,
  lastSyncAt: "2026-09-02T09:00:00.000Z",
  initialImportCompletedAt: "2026-09-02T09:00:00.000Z",
  createdAt: "2026-09-01T09:00:00.000Z",
  ...over,
} as MailboxFacts);

const HELD = "held@example.test";
const SECOND = "second@example.test";
const status: EngineStatus = {
  state: "serving", mode: "local", credentialState: "ready", mailboxId: "mbx-1", address: HELD,
} as EngineStatus;

function mount(facts: MailboxFacts[] | Promise<MailboxFacts[]>, failing: () => boolean = () => false): Promise<HTMLElement> {
  return mountInstallPane({
    status,
    answer: async ({ path }) => path !== "/mailboxes" ? undefined
      : failing() ? { body: { error: { code: "internal" } }, status: 500 } : { body: { items: await facts } },
  });
}

function connection(pane: HTMLElement): string {
  return within(pane).getByRole("group", { name: "Connection" }).textContent ?? "";
}

/* The day of the times below: the hour alone names a moment of today. */
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-02T10:00:00.000Z"));
});
afterEach(() => {
  cleanInstallPane();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Settings → This computer, the Connection row on its own", () => {
  it("a mailbox synced minutes ago reads Reachable with the sync time", async () => {
    const pane = await mount([row("mbx-1", HELD, { lastSyncAt: "2026-09-02T09:05:00.000Z" })]);
    await waitFor(() => expect(connection(pane)).toContain(`Reachable · ${clockOf("2026-09-02T09:05:00.000Z")}`));
  });

  it("two mailboxes, one never synced: the row takes the other one's time", async () => {
    const pane = await mount([
      row("mbx-1", HELD, { lastSyncAt: "2026-09-02T08:30:00.000Z" }),
      row("mbx-2", SECOND, { lastSyncAt: null }),
    ]);
    await waitFor(() => expect(connection(pane)).toContain(`Reachable · ${clockOf("2026-09-02T08:30:00.000Z")}`));
  });

  it("two mailboxes both synced: the newer time is the checked time", async () => {
    const pane = await mount([
      row("mbx-1", HELD, { lastSyncAt: "2026-09-02T07:15:00.000Z" }),
      row("mbx-2", SECOND, { lastSyncAt: "2026-09-02T08:45:00.000Z" }),
    ]);
    await waitFor(() => expect(connection(pane)).toContain(`Reachable · ${clockOf("2026-09-02T08:45:00.000Z")}`));
  });

  it("a mailbox last synced on another day names that day, never an hour that reads like today's", async () => {
    const pane = await mount([row("mbx-1", HELD, { lastSyncAt: "2026-08-12T09:05:00.000Z" })]);
    await waitFor(() => expect(connection(pane)).toMatch(/Reachable · .*Aug/));
    expect(connection(pane)).not.toContain(clockOf("2026-08-12T09:05:00.000Z"));
  });

  it("before the roster answers the row is Unknown, then Reachable once it has", async () => {
    let reply!: (facts: MailboxFacts[]) => void;
    const roster = new Promise<MailboxFacts[]>((resolve) => { reply = resolve; });
    const pane = await mount(roster);
    expect(connection(pane)).toContain("Unknown");
    reply([row("mbx-1", HELD)]);
    await waitFor(() => expect(connection(pane)).toContain(`Reachable · ${clockOf("2026-09-02T09:00:00.000Z")}`));
  });

  it("one failed read keeps the word, the third says Unknown, and Reachable again once it answers", async () => {
    const polls = new Set<() => void>();
    const every = globalThis.setInterval;
    vi.spyOn(globalThis, "setInterval").mockImplementation(((run: () => void, ms?: number) => {
      if (ms === FACTS_POLL_MS) polls.add(run);
      return every(run, ms);
    }) as typeof setInterval);
    const poll = () => act(async () => { for (const run of polls) run(); });
    let failing = false;
    const pane = await mount([row("mbx-1", HELD)], () => failing);
    await waitFor(() => expect(connection(pane)).toContain("Reachable"));
    failing = true;
    for (let missed = 1; missed < SYNC_FAILURE_STREAK; missed += 1) {
      await poll();
      await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
      expect(connection(pane), `${missed} missed`).toContain("Reachable");
    }
    await poll();
    await waitFor(() => expect(connection(pane)).toContain("Unknown"));
    failing = false;
    await poll();
    await waitFor(() => expect(connection(pane)).toContain("Reachable"));
  });

  it("a roster without a mailbox stays Unknown: nothing was reached yet", async () => {
    const pane = await mount([]);
    await waitFor(() => expect(connection(pane)).toContain("Unknown"));
    expect(connection(pane)).not.toContain("Reachable");
  });

  it("a mailbox with no sync time leaves Unknown: nothing was reached yet", async () => {
    const pane = await mount([row("mbx-1", HELD, { lastSyncAt: null })]);
    await waitFor(() => expect(connection(pane)).toContain("Unknown"));
    expect(connection(pane)).not.toContain("Reachable");
  });

  it("one mailbox out of reach stays Unreachable", async () => {
    const pane = await mount([row("mbx-1", HELD, { unreachableSince: "2026-09-02T09:00:00.000Z" })]);
    await waitFor(() => expect(connection(pane)).toContain("Unreachable"));
    expect(connection(pane)).not.toContain("Reachable");
  });
});