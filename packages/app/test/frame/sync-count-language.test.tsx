/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MailState, MailStateKey } from "@ohmail/app-logic/mail-state/mail-state";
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

const acts: ConnectionActs = { recover: "none", mailboxes: vi.fn(), help: vi.fn(), follow: vi.fn() };

function Slot({ mail }: { mail: MailState }) {
  const notice = useConnectionNotice(input(mail), acts, null, "mailboxes");
  return (
    <div>
      <span data-testid="title">{notice?.title ?? ""}</span>
      <span data-testid="line">{notice?.line ?? ""}</span>
    </div>
  );
}
const view = (locale: "en" | "de", mail: MailState) => (
  <TextProvider locale={locale} messages={FRAME_WORDS[locale]} timeZone="UTC">
    <Slot mail={mail} />
  </TextProvider>
);
const title = () => screen.getByTestId("title").textContent;
const line = () => screen.getByTestId("line").textContent;

describe("the first sync count keeps its heading's language", () => {
  it("says the count in the language of the rerendered notice, both ways", () => {
    vi.useFakeTimers();
    const thirty = ladder("importing", { count: 30, total: 100 });
    const { rerender } = render(view("en", thirty));
    expect(title()).toBe("First sync");
    expect(line()).toBe("30 of 100");

    rerender(view("de", thirty));
    expect(title()).toBe("Erste Synchronisierung");
    expect(line()).toBe("30 von 100");

    rerender(view("en", thirty));
    expect(title()).toBe("First sync");
    expect(line()).toBe("30 of 100");
  });

  it("holds the counted sentence for its window without a language switch", () => {
    vi.useFakeTimers();
    const { rerender } = render(view("en", ladder("importing", { count: 30, total: 100 })));
    expect(line()).toBe("30 of 100");

    rerender(view("en", ladder("importing", { count: 35, total: 100 })));
    expect(line()).toBe("30 of 100");

    act(() => {
      vi.advanceTimersByTime(ANNOUNCE_MS);
    });
    expect(line()).toBe("35 of 100");
  });
});
