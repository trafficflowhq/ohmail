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
  vi.unstubAllGlobals();
});

function ladder(key: string): MailState {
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
  } as MailState;
}

const input = (copyAsOf: string | null): ConnectionInput => ({
  mail: ladder("failing"),
  online: false,
  session: "live",
  host: null,
  copyAsOf,
});

const acts: ConnectionActs = { recover: NONE, mailboxes: vi.fn(), help: vi.fn(), follow: vi.fn() };

const wrapper = ({ children }: { children: ReactNode }): ReactNode => (
  <TextProvider locale="en" messages={fillOver(FRAME_WORDS.en, {})} timeZone="Europe/Zurich">
    {children}
  </TextProvider>
);

/** A browser whose en-CA falls back to en-GB: day-first digits instead of the year-first comparison key. */
function stubDayFirstIntl(): void {
  vi.stubGlobal(
    "Intl",
    Object.create(Intl, {
      DateTimeFormat: {
        value: new Proxy(Intl.DateTimeFormat, {
          construct(Target, [locale, options]) {
            return new Target(locale === "en-CA" ? "en-GB" : locale, options);
          },
        }),
      },
    }),
  );
}

describe("the offline copy's day survives a browser that formats dates day first", () => {
  it("names the day before today, across the Zurich midnight", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-26T15:00:00Z"));
    stubDayFirstIntl();
    const { result } = renderHook(
      () => useConnectionNotice(input("2026-11-24T23:30:00Z"), acts, null, "mailboxes"),
      { wrapper },
    );
    expect(result.current?.title).toBe("Offline since 25 Nov");
  });

  it("keeps saying the hour and minute while the copy is from today", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-26T15:00:00Z"));
    stubDayFirstIntl();
    const { result } = renderHook(
      () => useConnectionNotice(input("2026-11-26T08:24:00Z"), acts, null, "mailboxes"),
      { wrapper },
    );
    expect(result.current?.title).toBe("Offline since 09:24");
  });
});
