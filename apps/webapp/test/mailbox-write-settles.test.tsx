/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SETTLE_MS } from "@ohmail/app-logic/mailboxes/first-run/use-writes";
import { id, O, P } from "../../../packages/app/test/mailboxes/connect/support.js";
import { mountStage, stageRow } from "./_first-run-stage.js";

const existing = stageRow({ id: id("mb-old"), address: "already-here@example.test" });
const connected = stageRow({ id: id("mb-new"), address: "just-connected@example.test" });
const fresh = [existing, connected];

const rig = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("../app/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/api-client")>();
  return {
    ...actual,
    mailboxes: {
      ...actual.mailboxes,
      create: rig.create,
      discover: async () => null,
      oauthAvailability: async () => ({ available: false }),
    },
  };
});

const observers: MutationObserver[] = [];

beforeEach(() => {
  rig.create.mockReset().mockResolvedValue({ id: connected.id, address: connected.address });
  vi.useFakeTimers();
  vi.setSystemTime(new Date(Date.UTC(2026, 8, 20, 11)));
});

afterEach(() => {
  for (const observer of observers.splice(0)) observer.disconnect();
  cleanup();
  vi.useRealTimers();
});

function listPaint(el: HTMLElement) {
  if (!within(el).queryByRole("heading", { name: O.myMailboxes.replace(/\.$/, "") })) return null;
  return fresh.filter((row) => within(el).queryByText(row.address) !== null).map((row) => row.id);
}

async function add(read: () => Promise<readonly ReturnType<typeof stageRow>[]>) {
  const { webConnectWire } = await import("../app/(product)/mailbox/connect-wire.js");
  let rows: readonly ReturnType<typeof stageRow>[] = [existing];
  const refresh = vi.fn(async () => { rows = await read(); });
  const stage = await mountStage({
    at: "#/first-run/add",
    rows,
    refresh,
    live: () => rows,
    door: "cloud",
    service: "managed",
    connect: webConnectWire({ owner: () => "acct-1", returned: "page" }),
  });
  const paints: NonNullable<ReturnType<typeof listPaint>>[] = [];
  const observer = new MutationObserver(() => {
    const paint = listPaint(stage.el);
    if (paint !== null) paints.push(paint);
  });
  observers.push(observer);
  observer.observe(stage.el, { subtree: true, childList: true, characterData: true });

  await stage.press(P.otherShort);
  const page = within(stage.el);
  for (const [label, value] of [
    [O.address, connected.address],
    [O.password, "app-password-fixture"],
    [O.imapHost, "imap.example.test"],
    [O.smtpHost, "smtp.example.test"],
  ]) {
    await act(async () => { fireEvent.change(page.getByLabelText(label!), { target: { value } }); });
  }
  await stage.press(O.connect);
  expect(rig.create).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(stage.writes()).toEqual([{ next: "#/first-run/add?mailbox=mb-new&list=1", how: "replace" }]);
  return { stage, paints, refresh };
}

function expectChecking(el: HTMLElement) {
  expect(within(el).getByRole("heading", { name: O.resumeCheckingTitle })).toBeTruthy();
  expect(within(el).getByText(O.resumeChecking)).toBeTruthy();
  expect(within(el).queryByLabelText(O.address)).toBeNull();
  expect(within(el).queryByText(existing.address)).toBeNull();
  expect(listPaint(el)).toBeNull();
}

function expectFreshList(el: HTMLElement, paints: NonNullable<ReturnType<typeof listPaint>>[]) {
  expect(listPaint(el)).toEqual([existing.id, connected.id]);
  expect(paints.length).toBeGreaterThan(0);
  for (const paint of paints) expect(paint).toEqual([existing.id, connected.id]);
  expect(within(el).queryByText(O.resumeChecking)).toBeNull();
  expect(rig.create).toHaveBeenCalledTimes(1);
}

describe("the add flow waits for the mailbox list to include the newly connected row", () => {
  it("keeps the list out of every paint until the post-create read answers", async () => {
    const { stage, paints } = await add(() => new Promise((resolve) => setTimeout(() => resolve(fresh), 500)));
    expectChecking(stage.el);
    await act(async () => { await vi.advanceTimersByTimeAsync(499); });
    expectChecking(stage.el);
    expect(paints).toEqual([]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expectFreshList(stage.el, paints);
  });

  it("shows the checking sentence on a failed read and opens the fresh list after retry", async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error("The list is down.")).mockResolvedValueOnce(fresh);
    const { stage, paints, refresh } = await add(read);
    expectChecking(stage.el);
    expect(paints).toEqual([]);
    await stage.press(O.resumeRetry);
    expect(refresh).toHaveBeenCalledTimes(2);
    expectFreshList(stage.el, paints);
  });

  it("keeps waiting past the refresh bound until the original read answers", async () => {
    let release!: (rows: typeof fresh) => void;
    const { stage, paints } = await add(() => new Promise((resolve) => { release = resolve; }));
    await act(async () => { await vi.advanceTimersByTimeAsync(SETTLE_MS + 1); });
    expectChecking(stage.el);
    expect(paints).toEqual([]);
    await act(async () => { release(fresh); });
    expectFreshList(stage.el, paints);
  });
});

it("offers no retry while the confirmed mailbox is still being read", async () => {
  let release!: (rows: typeof fresh) => void;
  const { stage, paints, refresh } = await add(() => new Promise((resolve) => { release = resolve; }));
  for (const ms of [1, SETTLE_MS, 5000]) {
    await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    expectChecking(stage.el);
    expect(within(stage.el).queryByText(O.resumeRetry)).toBeNull();
    expect(within(stage.el).queryByText(O.connect)).toBeNull();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(rig.create).toHaveBeenCalledTimes(1);
  }
  await act(async () => { release(fresh); });
  expectFreshList(stage.el, paints);
});
