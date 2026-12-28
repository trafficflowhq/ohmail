/** @vitest-environment jsdom */
/**
 * The head of a letter dated late in the day, drawn just before midnight: once the day turns, the same head must greet
 * yesterday without a rerender — the mount's clock has to reach the head through context.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLetterHeadPresentation } from "../../src/reader/LetterHead.js";
import { PresentedMount } from "../../src/mail/ground/PresentedMount.js";
import { letter } from "./support/fake-mail.js";

const stable = vi.hoisted(() => ({
  engine: { read: () => ({}) },
  mailState: { mailboxes: [] as readonly unknown[], refresh: vi.fn() },
  holds: { held: [] as readonly unknown[], places: [] as readonly unknown[] },
  consent: {},
  partition: { consentView: {} },
  presented: {},
}));

vi.mock("@ohmail/app-logic/engine", () => ({
  useEngine: () => stable.engine,
  useDerivedVersion: () => 1,
  useDemoMode: () => false,
  useResolvedDemoMode: () => false,
}));
vi.mock("@ohmail/app-logic/mail-state", () => ({ useMailState: () => stable.mailState }));
vi.mock("../../src/frame/index.js", () => ({
  useRoomHolds: () => stable.holds,
  useRoomFacts: () => {},
}));
vi.mock("@ohmail/app-logic/consent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/consent")>()),
  useConsent: () => stable.consent,
  usePartitionOf: () => stable.partition,
}));
vi.mock("@ohmail/app-logic/reading", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ohmail/app-logic/reading")>()),
  presentedOver: () => stable.presented,
}));
vi.mock("../../src/frame/commands.js", () => ({
  useFrame: () => ({ plan: { device: "desktop" } }),
}));
vi.mock("../../src/frame/room.js", () => ({
  useOwnAddresses: () => [],
  useMailboxName: () => () => null,
  useMailboxWord: () => () => null,
}));
vi.mock("../../src/text/index.js", () => ({
  useLocale: () => "en",
  useTimeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  useText: () => Object.assign((key: string) => key, { has: () => false }),
}));

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(2026, 11, 28, 23, 59, 59) });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/* The head reads the clock of the device, whatever zone the test runs in. */
const SIX = new Date(2026, 11, 28, 18).toISOString();
const LATE_LETTER = letter("m", {
  date: SIX,
  sortAt: SIX,
  arrivedAt: SIX,
});

describe("the head when the day turns under it", () => {
  it("gives yesterday after midnight, with no rerender of the head", () => {
    const { result } = renderHook(
      () =>
        useLetterHeadPresentation({
          message: LATE_LETTER,
          detailsState: [true, vi.fn()],
          unread: true,
          notice: null,
          copy: null,
          card: null,
          narrow: false,
          onPerson: vi.fn(),
        }),
      { wrapper: PresentedMount },
    );
    expect(result.current.stamp.when).toBe("18:00");
    const full = result.current.stamp.full;
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(result.current.stamp.when).toBe("head.yesterday");
    expect(result.current.stamp.short).toBe("head.yesterday");
    expect(result.current.stamp.full).toBe(full);
  });
});
