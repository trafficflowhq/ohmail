/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MailState } from "@ohmail/app-logic/mail-state/mail-state";
import { NONE } from "../../src/host/index.js";
import {
  useConnectionNotice,
  type ConnectionActs,
  type ConnectionInput,
} from "../../src/frame/connection.js";
import { fillOver, TextProvider } from "../../src/text/index.js";
import { FRAME_WORDS } from "../support/frame-words.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function ladder(key: string, asOf: string): MailState {
  return {
    key,
    clock: false,
    count: 0,
    total: null,
    reason: null,
    errorCode: null,
    asOf,
    address: null,
    minutes: null,
    slow: false,
    screenerCandidate: false,
    pending: 0,
    filing: null,
    continuesAtFolder: null,
    settled: true,
    owed: false,
  } as MailState;
}

const input = (asOf: string): ConnectionInput => ({
  mail: ladder("stale", asOf),
  online: true,
  session: "live",
  host: null,
  desktopCopy: false,
});

const acts: ConnectionActs = { recover: NONE, mailboxes: vi.fn(), help: vi.fn(), follow: vi.fn() };

const wrapperFor =
  (locale: "en" | "de") =>
  ({ children }: { children: ReactNode }): ReactNode => (
    <TextProvider locale={locale} messages={fillOver(FRAME_WORDS[locale], {})} timeZone="Europe/Zurich">
      {children}
    </TextProvider>
  );

describe("the behind notice names the day the local copy last synced", () => {
  it("names the day and hour when the copy is from an earlier day", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
    const en = renderHook(() => useConnectionNotice(input("2026-12-17T08:12:00Z"), acts, null, "mailboxes"), {
      wrapper: wrapperFor("en"),
    });
    expect(en.result.current?.title).toBe("Syncing changes since Thu 17 Dec 2026, 09:12");
    const de = renderHook(() => useConnectionNotice(input("2026-12-17T08:12:00Z"), acts, null, "mailboxes"), {
      wrapper: wrapperFor("de"),
    });
    expect(de.result.current?.title).toBe("Abgleich seit Do 17 Dez. 2026, 09:12");
  });

  it("keeps saying the hour and minute while the copy is from today in Zurich", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-28T12:00:00Z"));
    const { result } = renderHook(
      () => useConnectionNotice(input("2026-12-27T23:12:00Z"), acts, null, "mailboxes"),
      {
        wrapper: wrapperFor("en"),
      },
    );
    expect(result.current?.title).toBe("Syncing changes since 00:12");
  });
});
