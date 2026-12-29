/** @vitest-environment jsdom */
/**
 * A tab returning from an hour away gets a persisted pageshow: the mounted "Checked" label must
 * drop at once, not wait for another render, while the real freshness rule says the facts are stale.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MailStateContext, type MailStateBinding } from "@ohmail/app-logic/mail-state/mail-state-binding";
import { TextProvider } from "../../src/text/index.js";
import { useLastMailCheckLabel } from "../../src/place-list/list-pull.js";
import ohboxEn from "../../messages/ohbox.en.json" with { type: "json" };

const START_MS = Date.parse("2026-12-28T09:24:00Z");
const binding = {
  mailboxes: [{ id: "box", status: "connected", lastSyncAt: "2026-12-28T09:24:00Z" }],
  factsReadAt: () => START_MS,
} as unknown as MailStateBinding;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mount() {
  return renderHook(() => useLastMailCheckLabel(true), {
    wrapper: ({ children }) => (
      <TextProvider locale="en" messages={{ ...ohboxEn }} timeZone="UTC">
        <MailStateContext.Provider value={binding}>{children}</MailStateContext.Provider>
      </TextProvider>
    ),
  });
}

it("says when mail was last checked while the facts are fresh", () => {
  vi.useFakeTimers({ now: new Date(START_MS) });
  const { result } = mount();
  expect(result.current).toBe("Checked 09:24");
});

it("drops the label on a persisted pageshow once the facts went stale", () => {
  vi.useFakeTimers({ now: new Date(START_MS) });
  const { result } = mount();
  expect(result.current).toBe("Checked 09:24");
  /* An hour away with no timer run and no rerender: the mount holds its old label. */
  vi.setSystemTime(new Date(START_MS + 60 * 60 * 1000));
  act(() => {
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  expect(result.current).toBeUndefined();
});
