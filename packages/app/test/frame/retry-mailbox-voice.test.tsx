/** @vitest-environment jsdom */
/**
 * Two timed-out rows draw two buttons of the same name; each one must say by its description
 * which mailbox it retries, naming the address already drawn in that row.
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

describe("which mailbox each retry button checks", () => {
  it("says the address beside the name of every enabled retry button", () => {
    render(
      <TextProvider locale="en" messages={{ ...frameEn, ...mailboxEn }} timeZone="UTC">
        <SyncActivity header pull={{ available: true, pulling: false, pull: vi.fn() }} />
      </TextProvider>,
    );
    const buttons = screen.getAllByRole("button", { name: "Try again" });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button.hasAttribute("disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Try again", description: "East" })).toBe(buttons[0]);
    expect(screen.getByRole("button", { name: "Try again", description: "West" })).toBe(buttons[1]);
  });

  it("points each description at the address of its own row", () => {
    const { container } = render(
      <TextProvider locale="en" messages={{ ...frameEn, ...mailboxEn }} timeZone="UTC">
        <SyncActivity header pull={{ available: true, pulling: false, pull: vi.fn() }} />
      </TextProvider>,
    );
    const buttons = screen.getAllByRole("button", { name: "Try again" });
    const described = buttons.map((button) =>
      document.getElementById(button.getAttribute("aria-describedby") ?? ""),
    );
    expect(described.map((element) => element?.textContent)).toEqual(["East", "West"]);
    for (const element of described) expect(element?.classList.contains("sync-name")).toBe(true);
    buttons.forEach((button, i) =>
      expect(button.closest(".sync-entry")).toBe(described[i]?.closest(".sync-entry")),
    );
    const names = container.querySelectorAll(".sync-name");
    expect(names).toHaveLength(2);
    expect([...names].map((name) => name.textContent)).toEqual(["East", "West"]);
  });
});
