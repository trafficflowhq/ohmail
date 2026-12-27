/** @vitest-environment jsdom */
import { cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MailState, MailStateKey } from "@ohmail/app-logic/mail-state/mail-state";
import { NONE } from "../../src/host/index.js";
import {
  useConnectionNotice,
  type ConnectionActs,
  type ConnectionInput,
} from "../../src/frame/connection.js";
import { noticeId } from "../../src/frame/notice-store.js";
import { TextProvider } from "../../src/text/index.js";
import { FRAME_WORDS } from "../support/frame-words.js";

afterEach(cleanup);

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

function wrap({ children }: { children: ReactNode }) {
  return (
    <TextProvider locale="en" messages={FRAME_WORDS.en} timeZone="UTC">
      {children}
    </TextProvider>
  );
}

/** The id one late interruption carries in the slot, read through the notice's own name. */
function lateId(mail: MailState): string {
  const input: ConnectionInput = { mail, online: true, session: "live", host: null };
  const acts: ConnectionActs = { recover: NONE, mailboxes: vi.fn(), help: vi.fn(), follow: vi.fn() };
  const { result } = renderHook(() => useConnectionNotice(input, acts), { wrapper: wrap });
  const notice = result.current;
  expect(notice).not.toBeNull();
  return noticeId(notice!);
}

describe("a late mailbox is named by the interruption, not the mailbox alone", () => {
  it("separates two quiet days of the same mailbox, and another mailbox at the first instant", () => {
    const first = lateId(ladder("behind", { mailboxId: "mb2", asOf: "2026-11-14T08:10:00Z" }));
    const nextDay = lateId(ladder("behind", { mailboxId: "mb2", asOf: "2026-11-15T18:30:00Z" }));
    expect(nextDay).not.toBe(first);
    const otherBox = lateId(ladder("behind", { mailboxId: "mb3", asOf: "2026-11-14T08:10:00Z" }));
    expect(otherBox).not.toBe(first);
  });

  it("keeps one id for one instant written with another offset spelling", () => {
    const first = lateId(ladder("behind", { mailboxId: "mb2", asOf: "2026-11-14T08:10:00Z" }));
    const same = lateId(ladder("behind", { mailboxId: "mb2", asOf: "2026-11-14T09:10:00+01:00" }));
    expect(same).toBe(first);
  });
});
