/** @vitest-environment jsdom */
/** A deferred resync's report must speak the language on screen when it lands, not when the press began. */
import { type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SyncActivity } from "../../src/frame/SyncActivity.js";
import { TextProvider } from "../../src/text/index.js";
import frameEn from "../../messages/frame.en.json" with { type: "json" };
import frameDe from "../../messages/frame.de.json" with { type: "json" };
import mailboxEn from "../../messages/mailboxes.en.json" with { type: "json" };
import mailboxDe from "../../messages/mailboxes.de.json" with { type: "json" };
const mocks = vi.hoisted(() => {
  let settle: (answer: { ok: boolean; value: null }) => void = () => undefined;
  return {
    report: vi.fn(),
    refresh: vi.fn(),
    resync: vi.fn(() => new Promise<{ ok: boolean; value: null }>((done) => (settle = done))),
    fire: (answer: { ok: boolean; value: null }) => settle(answer),
  };
});
vi.mock("@ohmail/app-logic/mail-state", async (original) => ({
  ...(await original<typeof import("@ohmail/app-logic/mail-state")>()),
  useMailState: () => ({
    state: { key: "idle", count: 0, total: 0, settled: true, owed: false },
    mailboxes: [],
    importOver: new Map(),
    rosterFailed: false,
    refresh: mocks.refresh,
  }),
}));
vi.mock("../../src/frame/ActivityCard.js", () => ({
  ActivityCard: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));
vi.mock("../../src/frame/commands.js", async (original) => ({
  ...(await original<typeof import("../../src/frame/commands.js")>()),
  useFrame: () => ({
    host: { wires: { mailboxes: { resync: mocks.resync } }, reads: {} },
    plan: { device: "desktop", pointer: "fine" },
    commands: {},
    report: mocks.report,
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
function view(locale: "en" | "de", children: ReactNode) {
  const messages = locale === "en" ? { ...frameEn, ...mailboxEn } : { ...frameDe, ...mailboxDe };
  return (
    <TextProvider locale={locale} messages={messages} timeZone="UTC">
      {children}
    </TextProvider>
  );
}
async function pressThen(locale: "en" | "de", answer: { ok: boolean; value: null }) {
  mocks.report.mockClear();
  mocks.refresh.mockClear();
  const card = render(
    view("en", <SyncActivity header pull={{ available: true, pulling: false, pull: vi.fn() }} />),
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  card.rerender(view(locale, null));
  await act(async () => {
    mocks.fire(answer);
  });
}
describe("the retry report speaks the language on screen when the answer lands", () => {
  it("switched from English to German: success says the queued words and refreshes once", async () => {
    await pressThen("de", { ok: true, value: null });
    expect(mocks.report).toHaveBeenCalledWith("Synchronisierung vorgemerkt");
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });
  it("switched from English to German: failure says the failed words and does not refresh", async () => {
    await pressThen("de", { ok: false, value: null });
    expect(mocks.report).toHaveBeenCalledWith("Abruf fehlgeschlagen");
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it("English unchanged: failure says Check failed once", async () => {
    await pressThen("en", { ok: false, value: null });
    expect(mocks.report).toHaveBeenCalledTimes(1);
    expect(mocks.report).toHaveBeenCalledWith("Check failed");
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
