/** @vitest-environment jsdom */
/**
 * Pressing Try again on a timed-out mailbox starts a check: the button leaves the open dialog
 * and focus must not fall to the body while the dialog is still open.
 */
import { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PullBinding } from "@ohmail/app-logic/session/pull-new-mail";
import { SyncActivity } from "../../src/frame/SyncActivity.js";
import { TextProvider } from "../../src/text/index.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import mailboxEn from "../../messages/mailboxes.en.json" with { type: "json" };

vi.mock("@ohmail/app-logic/mail-state", async (original) => ({
  ...(await original<typeof import("@ohmail/app-logic/mail-state")>()),
  useMailState: () => ({
    state: { key: "idle", count: 0, total: 0, settled: true, owed: false },
    mailboxes: [],
    importOver: new Map(),
    rosterFailed: false,
  }),
}));

vi.mock("../../src/frame/ActivityCard.js", () => ({
  ActivityCard: ({ children }: { children?: ReactNode }) => (
    <div role="dialog" tabIndex={-1}>
      {children}
    </div>
  ),
}));

vi.mock("../../src/frame/commands.js", async (original) => ({
  ...(await original<typeof import("../../src/frame/commands.js")>()),
  useFrame: () => ({
    host: { wires: { mailboxes: {} }, reads: {} },
    plan: { device: "desktop", pointer: "fine" },
  }),
}));

vi.mock("@ohmail/app-logic/session/sync-scheduler", async (original) => ({
  ...(await original<typeof import("@ohmail/app-logic/session/sync-scheduler")>()),
  syncMayRead: () => true,
}));

vi.mock("../../src/frame/sync-activity.js", async (original) => ({
  ...(await original<typeof import("../../src/frame/sync-activity.js")>()),
  useActivitySnapshot: () => ({ rows: [{ id: "a", address: "East" }] }),
  mailboxActivity: (rows: readonly { id: string; address: string }[]) =>
    rows.map((m) => ({ m, issue: "timedOut", loading: false, live: false, due: 0, percent: null })),
  loadingTotal: () => null,
  useSyncNotice: () => null,
  useCheckClock: () => undefined,
  useActivityTrigger: () => ({ trigger: null, open: true, close: () => undefined }),
}));

afterEach(cleanup);

function view(pull: PullBinding, extra?: ReactNode) {
  return (
    <TextProvider locale="en" messages={{ ...frameEn, ...mailboxEn }} timeZone="UTC">
      {extra}
      <SyncActivity header pull={pull} />
    </TextProvider>
  );
}

const checking = new Map([["a", { since: 1 }]]);

describe("focus stays inside the dialog when the check starts", () => {
  it("moves focus from the pressed retry button to the open dialog", () => {
    const pull = vi.fn();
    const retry = vi.fn();
    const card = render(view({ available: true, pulling: false, pull, retry, checks: checking }));
    const dialog = screen.getByRole("dialog");
    const button = screen.getByRole("button", { name: "Try again" });
    button.focus();
    fireEvent.click(button, { detail: 0 });
    card.rerender(view({ available: true, pulling: true, pull, retry }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(pull).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(dialog);
  });

  it("leaves focus alone when the pressed button does not own it", () => {
    const pull = vi.fn();
    const retry = vi.fn();
    const card = render(
      view({ available: true, pulling: false, pull, retry, checks: checking }, <button>Elsewhere</button>),
    );
    const outside = screen.getByRole("button", { name: "Elsewhere" });
    outside.focus();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }), { detail: 0 });
    card.rerender(view({ available: true, pulling: true, pull, retry }, <button>Elsewhere</button>));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(outside);
  });
});
