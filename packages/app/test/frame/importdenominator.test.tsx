/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { MailState, MailStateKey } from "@ohmail/app-logic/mail-state/mail-state";
import { NONE } from "../../src/host/index.js";
import {
  ANNOUNCE_MS,
  useConnectionNotice,
  type ConnectionActs,
  type ConnectionInput,
} from "../../src/frame/connection.js";
import { TextProvider } from "../../src/text/index.js";
import { FRAME_WORDS } from "../support/frame-words.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function ladder(key: MailStateKey, more: Partial<MailState> = {}): MailState {
  return {
    key,
    clock: false,
    count: 0,
    total: null,
    reason: null,
    errorCode: null,
    asOf: null,
    address: null,
    minutes: null,
    slow: false,
    screenerCandidate: false,
    pending: 0,
    filing: null,
    continuesAtFolder: null,
    settled: true,
    owed: false,
    ...more,
  } as MailState;
}
const input = (mail: MailState | null, more: Partial<ConnectionInput> = {}): ConnectionInput => ({
  mail,
  online: true,
  session: "live",
  host: null,
  ...more,
});

const acts: ConnectionActs = { recover: NONE, mailboxes: vi.fn(), help: vi.fn(), follow: vi.fn() };
const wrapper = ({ children }: { children: ReactNode }) => (
  <TextProvider locale="en" messages={FRAME_WORDS.en} timeZone="UTC">
    {children}
  </TextProvider>
);

function spoken() {
  return renderHook(
    ({ count, total }) =>
      useConnectionNotice(input(ladder("importing", { count, total })), acts, null, "mailboxes"),
    { wrapper, initialProps: { count: 100, total: 1000 } },
  );
}

it("the first sync's line follows the total, not only the twentieth of the way", () => {
  vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
  const { result, rerender } = spoken();
  expect(result.current?.line).toBe("100 of 1,000");

  rerender({ count: 200, total: 2000 });
  act(() => vi.advanceTimersByTime(ANNOUNCE_MS - 1));
  expect(result.current?.line).toBe("100 of 1,000");
  act(() => vi.advanceTimersByTime(1));
  expect(result.current?.line).toBe("200 of 2,000");

  // The total and the twentieth are the same as before: the line keeps the last published one.
  rerender({ count: 250, total: 2000 });
  act(() => vi.advanceTimersByTime(ANNOUNCE_MS));
  expect(result.current?.line).toBe("200 of 2,000");
});
