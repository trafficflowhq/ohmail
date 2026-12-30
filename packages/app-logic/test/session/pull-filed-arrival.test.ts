/** @vitest-environment jsdom */
/**
 * A pull counts a letter that came in with it as new when the letter stands in the Ohbox, in
 * News (under either folder name) or in Receipts. Letters that landed in the Screener, in Spam,
 * in Sent or anywhere else are not new mail for the pull.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY_NEWS_FOLDER } from "@trafficflow/core/folder-name";
import { usePullNewMail } from "../../src/session/pull-new-mail.js";
import type { MailboxProbe } from "../../src/mail-state/mail-state-binding.js";

interface Letter {
  id: string;
  mailboxId: string;
  folder: string;
  date?: string;
  sortAt?: string;
}

/** The mailbox store as the pull sees it: `before` is what stood before, `after` what stands after. */
const world = vi.hoisted(() => {
  const state: { before: Letter[]; after: Letter[] } = { before: [], after: [] };
  const engine = {
    pullAvailable: () => true,
    read: () => ({
      entries: () => state.before.map((entity) => ({ id: entity.id, entity })),
      list: () => state.after,
    }),
    syncOnce: () => Promise.resolve(),
    requestPull: () =>
      Promise.resolve({
        requested: 1,
        mailboxes: [{ id: "cedar", requestedAt: "2026-12-01T00:00:00.000Z" }],
      }),
  };
  return { engine, state };
});

vi.mock("../../src/engine/context.js", () => ({
  useEngine: () => world.engine,
  useDemoMode: () => false,
}));
vi.mock("../../src/session/browser-online.js", () => ({
  useBrowserOnline: () => true,
}));

const ANSWERS = [{ id: "cedar", status: "connected", lastSyncAt: "2026-12-01T00:01:00.000Z" }];

beforeEach(() => {
  vi.useFakeTimers();
  world.state.before = [];
  world.state.after = [];
});

afterEach(() => {
  vi.useRealTimers();
});

/** Runs one pull to its answer and returns what the binding says afterwards. */
async function runPull(before: Letter[], after: Letter[]) {
  world.state.before = before;
  world.state.after = after;
  const probe = vi.fn(async () => ANSWERS) as unknown as MailboxProbe;
  const { result, unmount } = renderHook(() => usePullNewMail(probe));
  await act(async () => {
    result.current.pull();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  const outcome = { arrived: result.current.arrived, result: result.current.result };
  unmount();
  return outcome;
}

const upToDate = (outcome: { arrived?: number; result?: { key: string } }) =>
  expect(outcome).toEqual({ arrived: undefined, result: { key: "pullCurrent" } });

describe("the count of what a pull brought", () => {
  it("counts a letter that stays in the inbox as one new message", async () => {
    const outcome = await runPull([], [{ id: "one", mailboxId: "cedar", folder: "INBOX" }]);
    expect(outcome.arrived).toBe(1);
  });

  it("counts a letter filed to News under its present folder name", async () => {
    const outcome = await runPull([], [{ id: "one", mailboxId: "cedar", folder: "ohmail/News" }]);
    expect(outcome.arrived).toBe(1);
  });

  it("counts a letter filed to News under its older folder name", async () => {
    const outcome = await runPull([], [{ id: "one", mailboxId: "cedar", folder: LEGACY_NEWS_FOLDER }]);
    expect(outcome.arrived).toBe(1);
  });

  it("counts a letter filed to Receipts beside one in the inbox as two new messages", async () => {
    const outcome = await runPull(
      [],
      [
        { id: "one", mailboxId: "cedar", folder: "ohmail/Receipts" },
        { id: "two", mailboxId: "cedar", folder: "INBOX" },
      ],
    );
    expect(outcome.arrived).toBe(2);
  });

  it("says up to date when the letters landed in the Screener, screened out, Spam, Sent or elsewhere", async () => {
    const outcome = await runPull(
      [],
      [
        { id: "one", mailboxId: "cedar", folder: "ohmail/Screener" },
        { id: "two", mailboxId: "cedar", folder: "ohmail/Screened" },
        { id: "three", mailboxId: "cedar", folder: "ohmail/Quarantine" },
        { id: "four", mailboxId: "cedar", folder: "Sent" },
        { id: "five", mailboxId: "cedar", folder: "Trash" },
        { id: "six", mailboxId: "cedar", folder: "Archive/2026" },
      ],
    );
    upToDate(outcome);
  });

  it("says up to date for a letter filed to News that was there before the pull", async () => {
    const old: Letter[] = [{ id: "old", mailboxId: "cedar", folder: "ohmail/News" }];
    const outcome = await runPull(old, [...old]);
    upToDate(outcome);
  });

  it("says up to date where only older mail of the mailbox was brought in beside the check", async () => {
    const old: Letter[] = [{ id: "old", mailboxId: "cedar", folder: "INBOX", date: "2026-12-01T09:00:00Z" }];
    const outcome = await runPull(old, [
      ...old,
      { id: "one", mailboxId: "cedar", folder: "ohmail/News", date: "2026-10-04T09:00:00Z" },
      { id: "two", mailboxId: "cedar", folder: "INBOX", date: "2026-11-02T09:00:00Z" },
    ]);
    upToDate(outcome);
  });

  it("counts a letter that was some hours on its way, one with a wrong date of its own and one without", async () => {
    const old: Letter[] = [{ id: "old", mailboxId: "cedar", folder: "INBOX", date: "2026-12-01T09:00:00Z" }];
    const outcome = await runPull(old, [
      ...old,
      { id: "one", mailboxId: "cedar", folder: "ohmail/News", date: "2026-11-30T21:00:00Z" },
      {
        id: "two",
        mailboxId: "cedar",
        folder: "INBOX",
        date: "2020-01-01T09:00:00Z",
        sortAt: "2026-12-01T09:05:00Z",
      },
      { id: "three", mailboxId: "cedar", folder: "INBOX" },
    ]);
    expect(outcome.arrived).toBe(3);
  });

  it("says up to date for old mail in a mailbox that had no letter, and counts one that came today", async () => {
    const old: Letter = {
      id: "one",
      mailboxId: "cedar",
      folder: "ohmail/News",
      date: "2022-03-01T09:00:00Z",
    };
    upToDate(await runPull([], [old]));
    const today: Letter = {
      id: "two",
      mailboxId: "cedar",
      folder: "ohmail/News",
      date: new Date().toISOString(),
    };
    expect((await runPull([], [old, today])).arrived).toBe(1);
  });

  it("counts today's letter beside one that names a day to come", async () => {
    const ahead = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const old: Letter[] = [{ id: "old", mailboxId: "cedar", folder: "INBOX", date: ahead }];
    const today: Letter = { id: "one", mailboxId: "cedar", folder: "INBOX", date: new Date().toISOString() };
    expect((await runPull(old, [...old, today])).arrived).toBe(1);
  });

  it("says up to date for a letter filed to News in a mailbox the pull did not ask", async () => {
    const outcome = await runPull([], [{ id: "one", mailboxId: "birch", folder: "ohmail/News" }]);
    upToDate(outcome);
  });
});
