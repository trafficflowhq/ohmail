/** @vitest-environment jsdom */
/**
 * When the check replaces the warning, the keyboard must stay in the dialog: taking away the
 * warning or the retry button must not strand focus on the body.
 */
import { type ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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
      <button>keep</button>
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

vi.mock("../../src/frame/sync-activity.js", async (original) => ({
  ...(await original<typeof import("../../src/frame/sync-activity.js")>()),
  useActivitySnapshot: () => ({ rows: [{ id: "east", address: "East" }] }),
  mailboxActivity: (rows: readonly { id: string; address: string }[]) =>
    rows.map((m) => ({ m, issue: "timedOut", loading: false, live: false, due: 0, percent: null })),
  loadingTotal: () => null,
  useSyncNotice: () => null,
  useCheckClock: () => undefined,
  useActivityTrigger: () => ({ trigger: null, open: true, close: () => undefined }),
}));

vi.mock("../../src/frame/SyncStatus.js", () => ({ SyncStatus: () => null }));

afterEach(cleanup);

const tree = (pulling: boolean) => (
  <TextProvider locale="en" messages={{ ...frameEn, ...mailboxEn }} timeZone="UTC">
    <SyncActivity header pull={{ available: true, pulling, pull: vi.fn() }} />
  </TextProvider>
);

describe("the keyboard place when a mailbox check replaces a warning", () => {
  it.each([
    ["the warning", () => document.querySelector<HTMLElement>(".sync-warning")!],
    ["the retry button", () => screen.getByRole("button", { name: "Try again" })],
  ])("lands focus on the dialog when %s is taken away", async (_name, find) => {
    const view = render(tree(false));
    const stranded = find();
    stranded.focus();
    expect(document.activeElement).toBe(stranded);
    view.rerender(tree(true));
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("dialog"));
    });
  });

  it("leaves a control outside the details where it stands", () => {
    const view = render(tree(false));
    const sibling = screen.getByRole("button", { name: "keep" });
    sibling.focus();
    view.rerender(tree(true));
    expect(document.activeElement).toBe(sibling);
  });
});
