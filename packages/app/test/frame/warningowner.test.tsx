/** @vitest-environment jsdom */
/**
 * Two timed-out rows draw two warning images; each one, when it takes focus, must describe
 * the mailbox of its own row by the address already printed in that row.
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
  ActivityCard: ({ children }: { children?: ReactNode }) => <>{children}</>,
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
  useActivitySnapshot: () => ({
    rows: [
      { id: "a", address: "East" },
      { id: "b", address: "West" },
    ],
  }),
  mailboxActivity: (rows: readonly { id: string; address: string }[]) =>
    rows.map((m) => ({ m, issue: "timedOut", loading: false, live: false, due: 0, percent: null })),
  loadingTotal: () => null,
  useSyncNotice: () => null,
  useCheckClock: () => undefined,
  useActivityTrigger: () => ({ trigger: null, open: true, close: () => undefined }),
}));

afterEach(cleanup);

describe("which mailbox each sync warning names", () => {
  const tree = (
    <TextProvider locale="en" messages={{ ...frameEn, ...mailboxEn }} timeZone="UTC">
      <SyncActivity header pull={{ available: true, pulling: false, pull: vi.fn() }} />
    </TextProvider>
  );

  it("describes a focused warning with the address of its own row", () => {
    render(tree);
    const warnings = screen.getAllByRole("img", { name: frameEn.sync.timedOut });
    expect(warnings).toHaveLength(2);
    expect(screen.getByRole("img", { name: frameEn.sync.timedOut, description: "East" })).toBe(warnings[0]);
    expect(screen.getByRole("img", { name: frameEn.sync.timedOut, description: "West" })).toBe(warnings[1]);
    const addresses = ["East", "West"];
    warnings.forEach((warning, i) => {
      warning.focus();
      expect(document.activeElement).toBe(warning);
      const described = document.getElementById(warning.getAttribute("aria-describedby") ?? "");
      expect(described?.textContent).toBe(addresses[i]);
      expect(described?.classList.contains("sync-name")).toBe(true);
      expect(warning.closest(".sync-entry")).toBe(described?.closest(".sync-entry"));
    });
  });

  it("keeps the second retry button described by its mailbox", () => {
    render(tree);
    const buttons = screen.getAllByRole("button", { name: "Try again" });
    expect(buttons).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Try again", description: "West" })).toBe(buttons[1]);
  });
});
