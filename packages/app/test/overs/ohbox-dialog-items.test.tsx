/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { OhboxHead } from "../../src/ohbox/OhboxHead.js";

const h = vi.hoisted(() => ({ toggle: vi.fn(), over: vi.fn() }));

vi.mock("../../src/text/index.js", () => ({
  useText: () => (key: string) => key,
  useLocale: () => "en",
}));

vi.mock("../../src/frame/commands.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/frame/commands.js")>();
  const { createContext } = await import("react");
  return {
    ...actual,
    FrameContext: createContext({ api: { plan: { device: "fold" }, commands: { over: h.over } } }),
    useFrame: () => ({ host: { session: { scope: null } }, commands: {}, plan: { rail: "icons" } }),
    useNotice: () => {},
  };
});

vi.mock("@ohmail/app-logic/keys", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/keys")>();
  return { ...actual, useBinding: () => ({ chord: "?" }) };
});

vi.mock("@ohmail/ui/base", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/ui/base")>();
  return {
    ...actual,
    Button: ({ label, onPress }: { label?: string; onPress?: () => void }) => (
      <button type="button" aria-label={label} onClick={onPress} />
    ),
    Menu: ({ open, children }: { open: boolean; children?: ReactNode }) =>
      open ? <div>{children}</div> : null,
  };
});

vi.mock("@ohmail/ui/mail", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/ui/mail")>();
  return {
    ...actual,
    ListHead: ({ title, aside }: { title?: ReactNode; aside?: ReactNode }) => (
      <div>
        {title}
        {aside}
      </div>
    ),
  };
});

vi.mock("../../src/frame/sync-activity.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/frame/sync-activity.js")>();
  return {
    ...actual,
    useActivityTrigger: () => ({ open: false, close: vi.fn(), toggle: h.toggle, trigger: { current: null } }),
  };
});

vi.mock("../../src/frame/SyncActivity.js", () => ({ PhoneActivity: () => null }));
vi.mock("../../src/action/ActionCircle.js", () => ({ ActionCircle: () => null }));
vi.mock("../../src/place-list/QuickFind.js", () => ({ QuickFind: () => null }));
vi.mock("../../src/place-list/ListActions.js", () => ({ ListActions: () => null }));
vi.mock("../../src/mail-state/account-display.js", () => ({ useAccountDisplay: () => null }));
vi.mock("@ohmail/app-logic/storage/persisted-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@ohmail/app-logic/storage/persisted-ui")>();
  return { ...actual, usePersistedIdSet: () => ({ has: () => false, set: vi.fn() }) };
});
vi.mock("../../src/place-list/list-pull.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/place-list/list-pull.js")>();
  return { ...actual, useLastMailCheckLabel: () => undefined };
});

afterEach(cleanup);

/** The head of a fold under a finger: its tools stand in the list's menu. */
function mountMenu() {
  const props = {
    model: { navRows: [], unreadIds: [], mayState: false },
    beside: { pull: { busy: false, run: vi.fn() } },
    plan: { device: "fold", pointer: "coarse", rail: "icons" },
    elsewhere: 0,
    onMarkAllRead: null,
  } as unknown as ComponentProps<typeof OhboxHead>;
  render(<OhboxHead {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "list.menu" }));
}

it("announces the activity item as one that opens a dialog", () => {
  mountMenu();
  expect(screen.getByRole("menuitem", { name: "activity" }).getAttribute("aria-haspopup")).toBe("dialog");
});

it("announces the shortcuts item as one that opens a dialog", () => {
  mountMenu();
  expect(screen.getByRole("menuitem", { name: "title" }).getAttribute("aria-haspopup")).toBe("dialog");
});

it("leaves Pull new mail a plain command without a popup", () => {
  mountMenu();
  expect(screen.getByRole("menuitem", { name: "list.pull" }).getAttribute("aria-haspopup")).toBeNull();
});
