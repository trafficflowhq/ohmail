/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  standingSaid,
  TRIAL_NOTICE_MS,
  useStandingNotice,
  type AccountStanding,
} from "../../src/frame/standing-notice.js";
import { TextProvider } from "../../src/text/index.js";
import { FRAME_WORDS } from "../support/frame-words.js";

/**
 * THE ACCOUNT'S STANDING IN THE NOTICE SLOT, the same on every host: the day after a trial's end and a failed
 * payment say what happened and the day the service organizes until, with the way to the subscription pane where
 * the host has one, and without it on a store build.
 */
/** The day the service organizes until: 24 November, ten in the morning UTC. */
const UNTIL = new Date(Date.UTC(2026, 10, 24, 10)).toISOString();
const words =
  (locale: "en" | "de") =>
  ({ children }: { children: ReactNode }) => (
    <TextProvider locale={locale} messages={FRAME_WORDS[locale]} timeZone="Europe/Zurich">
      {children}
    </TextProvider>
  );
const draw = (standing: AccountStanding | null, toBilling: (() => void) | null, locale: "en" | "de" = "en") =>
  renderHook(({ s }) => useStandingNotice(s, toBilling), {
    wrapper: words(locale),
    initialProps: { s: standing },
  });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the account's standing, as a notice", () => {
  it("says nothing for an open account, a running trial, a closed one, or a grace with no day to name", () => {
    for (const standing of [
      null,
      undefined,
      {},
      { state: "active" },
      { state: "trialing", trialEndsAt: UNTIL },
      { state: "closed" },
      { state: "grace" },
      { state: "grace", graceUntil: "soon" },
    ]) {
      expect(standingSaid(standing)).toBeNull();
    }
    expect(standingSaid({ state: "grace", graceUntil: UNTIL })).toEqual({ kind: "grace", until: UNTIL });
    expect(standingSaid({ state: "past_due", graceUntil: UNTIL })).toEqual({ kind: "payment", until: UNTIL });
    expect(standingSaid({ state: "past_due" })).toEqual({ kind: "payment", until: null });
  });

  it("the day after a trial's end: the trial ended, the day it organizes until, and the way to the subscription", () => {
    const toBilling = vi.fn();
    const { result } = draw({ state: "grace", graceUntil: UNTIL }, toBilling);
    expect(result.current).toMatchObject({
      kind: "grace",
      hot: true,
      title: "Trial ended",
      line: "Organizing until 24 Nov 2026.",
    });
    expect(result.current?.acts?.map((a) => a.label)).toEqual(["Open Billing", "Hide"]);
    result.current!.acts![0]!.onPress();
    expect(toBilling).toHaveBeenCalledTimes(1);
  });

  it("says it in German", () => {
    const { result } = draw({ state: "grace", graceUntil: UNTIL }, () => {}, "de");
    expect(result.current?.title).toBe("Testphase beendet");
    expect(result.current?.line).toBe("Organisiert bis 24.11.2026.");
    expect(result.current?.acts?.map((a) => a.label)).toEqual(["Abrechnung öffnen", "Ausblenden"]);
  });

  it("a failed payment names its day too, and stands without one where the service sent none", () => {
    expect(draw({ state: "past_due", graceUntil: UNTIL }, () => {}).result.current).toMatchObject({
      kind: "payment",
      hot: true,
      title: "Payment failed",
      line: "Organizing until 24 Nov 2026.",
    });
    const undated = draw({ state: "past_due" }, () => {}).result.current;
    expect(undated?.title).toBe("Payment failed");
    expect(undated?.line).toBeUndefined();
  });

  it("a store build states the fact and offers only to put it away: no way to a page where a plan is bought", () => {
    const { result } = draw({ state: "grace", graceUntil: UNTIL }, null);
    expect(result.current?.title).toBe("Trial ended");
    expect(result.current?.acts?.map((a) => a.label)).toEqual(["Hide"]);
  });

  it("a running trial says its end in its last two days, and not before, at or after it", () => {
    const ends = Date.parse(UNTIL);
    const trial = { state: "trialing", trialEndsAt: UNTIL };
    expect(standingSaid(trial, ends - TRIAL_NOTICE_MS - 1)).toBeNull();
    expect(standingSaid(trial, ends - TRIAL_NOTICE_MS)).toEqual({ kind: "trial", until: UNTIL });
    expect(standingSaid(trial, ends - 1)).toEqual({ kind: "trial", until: UNTIL });
    expect(standingSaid(trial, ends)).toBeNull();
    expect(standingSaid({ state: "trialing" }, ends - 1)).toBeNull();
    expect(standingSaid({ state: "active", trialEndsAt: UNTIL }, ends - 1)).toBeNull();
  });

  it("the trial's last two days: the day it ends and the way to the subscription, quiet, in both languages", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(UNTIL) - 60 * 60 * 1000);
    const en = draw({ state: "trialing", trialEndsAt: UNTIL }, () => {}).result.current;
    expect(en).toMatchObject({ kind: "trial", title: "Trial ends 24 Nov 2026" });
    expect(en?.hot).toBeUndefined();
    expect(en?.line).toBeUndefined();
    expect(en?.acts?.map((a) => a.label)).toEqual(["Open Billing", "Hide"]);
    expect(draw({ state: "trialing", trialEndsAt: UNTIL }, () => {}, "de").result.current?.title).toBe(
      "Testphase endet am 24.11.2026",
    );
  });

  it("a store build says no trial end: with nothing stopping yet it would only point at subscribing", () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(UNTIL) - 60 * 60 * 1000);
    expect(draw({ state: "trialing", trialEndsAt: UNTIL }, null).result.current).toBeNull();
  });

  it("put away, it stays away for that day, and a new day is said again", () => {
    const { result, rerender } = draw({ state: "grace", graceUntil: UNTIL }, () => {});
    act(() => {
      result.current!.acts![1]!.onPress();
    });
    expect(result.current).toBeNull();
    rerender({ s: { state: "grace", graceUntil: UNTIL } });
    expect(result.current).toBeNull();
    rerender({ s: { state: "past_due", graceUntil: new Date(Date.UTC(2026, 11, 1, 10)).toISOString() } });
    expect(result.current?.title).toBe("Payment failed");
  });
});
