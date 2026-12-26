/** @vitest-environment jsdom */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { MailWidgetRecord } from "../src/calendar/mail-widget-record";
import { PhoneMailWidgets } from "../web/src/page";

const mocks = vi.hoisted(() => {
  const state = { count: 1, revision: 0 };
  return { state, engine: { read: () => state.count } };
});

vi.mock("@ohmail/app/frame", () => ({}));
vi.mock("@ohmail/app/settings", () => ({}));
vi.mock("@ohmail/app/mail/start", () => ({}));
vi.mock("@ohmail/app/calsettings", () => ({}));
vi.mock("@ohmail/app/host", () => ({}));
vi.mock("@ohmail/app/text", () => ({}));
vi.mock("@ohmail/ui/base", () => ({}));
vi.mock("@ohmail/ui/theme", () => ({}));
vi.mock("../web/src/notices", () => ({}));
vi.mock("../web/src/calendar-device", () => ({}));
vi.mock("../web/src/calendar-record", () => ({}));
vi.mock("../web/src/phone-language", () => ({}));
vi.mock("@ohmail/app-logic/engine", () => ({
  useEngine: () => mocks.engine,
  useDerivedVersion: () => mocks.state.revision,
  useSyncStatus: () => ({}),
}));
vi.mock("@ohmail/app-logic/session/session-truth", () => ({ useSessionDead: () => false }));
vi.mock("../src/calendar/mail-widget-projection", () => ({
  mailWidgetRecord: (unread: number) => ({ unread, waiting: 0, later: 0, rows: [], answers: [] }),
}));

afterEach(() => {
  cleanup();
  mocks.state.count = 1;
  mocks.state.revision = 0;
});

it("sends the count back when it rebounds while a send is still pending", async () => {
  let settle!: (kept: boolean) => void;
  const held = new Promise<boolean>((resolve) => { settle = resolve; });
  const send = vi.fn<(snapshot: MailWidgetRecord | null) => Promise<boolean>>()
    .mockResolvedValueOnce(true).mockReturnValueOnce(held).mockResolvedValue(true);
  const view = render(<PhoneMailWidgets send={send} />);
  await act(async () => {});
  expect(send.mock.calls.map(([snapshot]) => snapshot?.unread)).toEqual([1]);

  mocks.state.count = 2;
  mocks.state.revision = 1;
  view.rerender(<PhoneMailWidgets send={send} />);
  await act(async () => {});
  expect(send).toHaveBeenCalledTimes(2);

  mocks.state.count = 1;
  mocks.state.revision = 2;
  view.rerender(<PhoneMailWidgets send={send} />);
  await act(async () => {});

  await act(async () => { settle(true); await held; });
  expect(send.mock.calls.map(([snapshot]) => snapshot?.unread)).toEqual([1, 2, 1]);

  mocks.state.revision = 3;
  view.rerender(<PhoneMailWidgets send={send} />);
  await act(async () => {});
  expect(send).toHaveBeenCalledTimes(3);
  view.unmount();
});