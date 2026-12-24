/** @vitest-environment jsdom */
/**
 * THE DAY AFTER A TRIAL'S END, ON THE PHONE'S PAGE. A phone paired to a service that meters its account says in
 * the frame's notice slot what the web's tab says: the trial ended and the day ohmail organizes until. It offers no
 * way to a page where a plan is bought, and a phone with no hosted account behind it has no such notice at all.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { NONE, type DeviceNotifications, type HostContract } from "@ohmail/app/host";
import type { FrameNotice } from "@ohmail/app/frame";
import { TextProvider } from "@ohmail/app/text";
import type { ShellSetting } from "../apps/mobile/src/shell/bridge-kinds";
import { phoneHost, type PhoneSupplies } from "../apps/mobile/web/src/host";
import { FRAME_WORDS } from "../packages/app/test/support/frame-words.js";

/** The day the service organizes until: 24 November, ten in the morning UTC. */
const UNTIL = new Date(Date.UTC(2026, 10, 24, 10)).toISOString();
const named = <T,>(name: string) => ({ named: name }) as unknown as T;

/** Native's signal that the app came back to the front, fired by the test. */
let toFront: Array<(why: "foreground" | "push") => void> = [];
const wake = { subscribe: (woke: (why: "foreground" | "push") => void) => { toFront.push(woke); return () => { toFront = toFront.filter((w) => w !== woke); }; } };

/** The phone's host over an account door that answers `/account/access` with `answer`, or refuses it. */
function hostOn(setting: ShellSetting, answer: (() => unknown) | null): { host: HostContract; asked: string[] } {
  const asked: string[] = [];
  const accountFetch = (async (path: string) => {
    asked.push(path);
    if (answer === null) throw new Error("no answer");
    return answer();
  }) as PhoneSupplies["accountFetch"];
  const host = phoneHost(named("engine"), {
    setting, scope: "p0123456789abcdef0123456789abcdef", accountId: "acct-1", build: { version: null, commit: null },
  }, {
    signOut: named("signOut"), notifications: named<DeviceNotifications>("notifications"),
    mailboxWires: named("mailboxWires"), accountFetch,
    frame: {
      places: named("places"), stages: named("stages"), reader: named("reader"), above: named("above"), overs: named("overs"),
      address: named("address"), window: named("window"), appearance: named("appearance"), recover: named("recover"), calendar: NONE,
    },
    signals: {
      linkIn: named("linkIn"), posture: named("posture"), insets: named("insets"), keyboard: named("keyboard"),
      back: named("back"), wake,
    },
  });
  return { host, asked };
}

const words = (locale: "en" | "de") => ({ children }: { children: ReactNode }) => (
  <TextProvider locale={locale} messages={FRAME_WORDS[locale]} timeZone="Europe/Zurich">{children}</TextProvider>
);
function says(host: HostContract, locale: "en" | "de" = "en") {
  const entry = host.features.accountStrip;
  if (entry === NONE || entry.notice === undefined) throw new Error("the phone's accountStrip entry says no notice");
  return renderHook(entry.notice as () => readonly FrameNotice[], { wrapper: words(locale) });
}

afterEach(() => {
  cleanup();
  toFront = [];
  vi.useRealTimers();
});

describe("the phone's account standing, as the frame's notice", () => {
  it("the day after a trial's end: the trial ended and the day it organizes until, with no way to a purchase", async () => {
    const { host, asked } = hostOn("managed", () => ({ metered: true, access: "open", lifecycle: { state: "grace", graceUntil: UNTIL } }));
    const { result } = says(host, "de");
    await waitFor(() => expect(result.current).toHaveLength(1));
    expect(asked).toEqual(["/account/access"]);
    expect(result.current[0]).toMatchObject({ kind: "grace", hot: true, title: "Testphase beendet", line: "Organisiert bis 24.11.2026." });
    expect(result.current[0]!.acts?.map((a) => a.label)).toEqual(["Ausblenden"]);
    act(() => { result.current[0]!.acts![0]!.onPress(); });
    expect(result.current).toEqual([]);
  });

  it("a failed payment is said too, and an account that is open or not metered says nothing", async () => {
    const failed = says(hostOn("managed", () => ({ metered: true, lifecycle: { state: "past_due", graceUntil: UNTIL } })).host);
    await waitFor(() => expect(failed.result.current).toHaveLength(1));
    expect(failed.result.current[0]).toMatchObject({ kind: "payment", title: "Payment failed", line: "Organizing until 24 Nov 2026." });
    for (const answer of [{ metered: true, lifecycle: { state: "active" } }, { metered: false, lifecycle: { state: "grace", graceUntil: UNTIL } }]) {
      const { host, asked } = hostOn("selfHosted", () => answer);
      const { result } = says(host);
      await waitFor(() => expect(asked).toHaveLength(1));
      await act(async () => { await Promise.resolve(); });
      expect(result.current).toEqual([]);
    }
  });

  it("asks again when the app comes back to the front: at most once in a quarter of an hour, and on every return while a notice stands", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(Date.UTC(2026, 10, 23, 8)));
    const later = (minutes: number): void => { vi.setSystemTime(new Date(Date.now() + minutes * 60_000)); };
    const front = async (why: "foreground" | "push" = "foreground"): Promise<void> => {
      await act(async () => { for (const woke of toFront) woke(why); for (let i = 0; i < 6; i += 1) await Promise.resolve(); });
    };
    let standing: unknown = { metered: true, lifecycle: { state: "active" } };
    const { host, asked } = hostOn("managed", () => standing);
    const { result } = says(host);
    await front("push");
    expect(asked).toHaveLength(1);
    // Nothing to say: a return three minutes later asks nothing, one after sixteen does. A push is no return.
    later(3);
    await front();
    expect(asked).toHaveLength(1);
    standing = { metered: true, lifecycle: { state: "grace", graceUntil: UNTIL } };
    later(13);
    await front("push");
    expect(asked).toHaveLength(1);
    await front();
    expect(asked).toHaveLength(2);
    expect(result.current).toHaveLength(1);
    // A notice stands: the person pays elsewhere, comes back three minutes later, and it is gone.
    standing = { metered: true, lifecycle: { state: "active" } };
    later(3);
    await front();
    expect(asked).toHaveLength(3);
    expect(result.current).toEqual([]);
  });

  it("a read that fails says nothing", async () => {
    const refused = says(hostOn("managed", null).host);
    await act(async () => { await Promise.resolve(); });
    expect(refused.result.current).toEqual([]);
  });

  it("a running trial's end is not said on the phone: with nothing stopping yet it would only point at subscribing", async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const { host, asked } = hostOn("managed", () => ({ metered: true, lifecycle: { state: "trialing", trialEndsAt: tomorrow } }));
    const { result } = says(host);
    await waitFor(() => expect(asked).toHaveLength(1));
    await act(async () => { await Promise.resolve(); });
    expect(result.current).toEqual([]);
  });

  it("a phone with no hosted account behind it has no such notice", () => {
    for (const setting of ["desktopHost", "standalone"] as const) {
      expect(hostOn(setting, () => ({})).host.features.accountStrip).toBe(NONE);
    }
  });
});
