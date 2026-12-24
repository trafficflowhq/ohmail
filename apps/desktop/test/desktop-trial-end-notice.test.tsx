/** @vitest-environment jsdom */
/**
 * The day after a trial's end, and after a failed payment, a Cloud desktop window says so in the frame's notice
 * slot as the web's tab does: what happened, the day ohmail organizes until, and the way to the subscription pane.
 * The Mac App Store copy states the fact and offers no way to a page where a plan is bought.
 */
import { createElement as h } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FrameContext, type FrameInner } from "../../../packages/app/src/frame/commands.js";

interface Said {
  readonly kind: string;
  readonly title: string;
  readonly line?: string;
  readonly hot?: boolean;
  readonly acts?: readonly { readonly label: string; readonly onPress: () => void }[];
}
interface Handed {
  readonly features: Record<string, { readonly notice?: () => readonly Said[] } | "none">;
}

const seen: { host: Handed | null } = { host: null };
vi.mock("../../webapp/app/shell/browser-mail", async () => {
  const real = await vi.importActual<object>("../../webapp/app/shell/browser-mail");
  return {
    ...real,
    MailFrame: ({ host }: { host: Handed }) => {
      seen.host = host;
      return null;
    },
  };
});

import type { EngineStatus } from "../src/bridge-fetch.js";
import { DesktopFrame, type DesktopFrameProps } from "../src/DesktopFrame.js";
import { DesktopLocale } from "../src/DesktopLocale.js";
import { linkSlot } from "../src/link-in.js";

const named = <T,>(name: string) => ({ named: name }) as unknown as T;
/** The day the service organizes until: 24 November, ten in the morning UTC. */
const UNTIL = new Date(Date.UTC(2026, 10, 24, 10)).toISOString();
const base: DesktopFrameProps = {
  engine: named("engine"), status: { state: "serving", mode: "cloud" } as EngineStatus, session: "live",
  sessionRefused: false, sealFailed: false, paired: false, hostLabel: null, freshness: null, account: null,
  storage: null, mayLinkOut: true, manageOffered: true, withdrawManage: () => undefined, rereadAccess: () => undefined,
  reuseSweeps: [], recheckSweeps: async () => undefined, ai: null, setAi: () => undefined,
  onStatus: () => undefined, openOverlay: () => undefined, takeOver: () => undefined, firstRunOpen: false,
  firstRun: undefined, takesMailLinks: true, scope: "a-mailbox", onUnread: () => undefined, liveBody: named("liveBody"),
  links: linkSlot(),
  connection: { read: () => null, subscribe: () => () => undefined, set: () => undefined } as unknown as DesktopFrameProps["connection"],
};

let root: Root | null = null;
let said: readonly Said[] = [];
function Says({ notice }: { notice: () => readonly Said[] }) {
  said = notice();
  return null;
}
afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  said = [];
  seen.host = null;
});

/** What the window's account strip says for these props, and the frame command its presses reach. */
async function strip(props: Partial<DesktopFrameProps>): Promise<{ said: readonly Said[]; go: ReturnType<typeof vi.fn> }> {
  const frame = createRoot(document.createElement("div"));
  await act(async () => frame.render(h(DesktopLocale, null, h(DesktopFrame, { ...base, ...props }))));
  const entry = seen.host?.features.accountStrip;
  await act(async () => frame.unmount());
  if (entry === undefined || entry === "none" || entry.notice === undefined) throw new Error("the window's accountStrip entry says no notice");
  const notice = entry.notice;
  root = createRoot(document.createElement("div"));
  const go = vi.fn();
  const context = { api: { commands: { go } } } as unknown as FrameInner;
  await act(async () =>
    root!.render(h(DesktopLocale, null, h(FrameContext.Provider, { value: context }, h(Says, { notice })))),
  );
  return { said, go };
}

describe("the desktop's account standing, as the frame's notice", () => {
  it("the day after a trial's end: the trial ended, the day it organizes until, and the way to the subscription", async () => {
    const { said: now, go } = await strip({ lifecycleState: "grace", planFacts: { state: "grace", graceUntil: UNTIL } });
    expect(now).toHaveLength(1);
    expect(now[0]).toMatchObject({ kind: "grace", hot: true, title: "Trial ended" });
    expect(now[0]!.line).toMatch(/^Organizing until .*2026\.$/);
    expect(now[0]!.acts?.map((a) => a.label)).toEqual(["Open Billing", "Hide"]);
    now[0]!.acts![0]!.onPress();
    expect(go).toHaveBeenCalledWith({ place: "settings", sub: "billing" });
  });

  it("a failed payment names the day it organizes until", async () => {
    const { said: now } = await strip({ lifecycleState: "past_due", planFacts: { state: "past_due", graceUntil: UNTIL } });
    expect(now[0]).toMatchObject({ kind: "payment", title: "Payment failed" });
    expect(now[0]!.line).toMatch(/^Organizing until .*2026\.$/);
  });

  it("the store copy states the fact and offers no way to billing", async () => {
    const { said: now, go } = await strip({
      mayLinkOut: false, lifecycleState: "grace", planFacts: { state: "grace", graceUntil: UNTIL },
    });
    expect(now[0]).toMatchObject({ kind: "grace", title: "Trial ended" });
    expect(now[0]!.acts?.map((a) => a.label)).toEqual(["Hide"]);
    expect(go).not.toHaveBeenCalled();
  });

  it("a trial's last two days: the day it ends and the way to the subscription; the store copy says no trial end", async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const trial = { lifecycleState: "trialing", planFacts: { state: "trialing", trialEndsAt: tomorrow } };
    const { said: now, go } = await strip(trial);
    expect(now).toHaveLength(1);
    expect(now[0]).toMatchObject({ kind: "trial" });
    expect(now[0]!.title).toMatch(/^Trial ends /);
    expect(now[0]!.acts?.map((a) => a.label)).toEqual(["Open Billing", "Hide"]);
    now[0]!.acts![0]!.onPress();
    expect(go).toHaveBeenCalledWith({ place: "settings", sub: "billing" });
    expect((await strip({ ...trial, mayLinkOut: false })).said).toEqual([]);
    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    expect((await strip({ lifecycleState: "trialing", planFacts: { state: "trialing", trialEndsAt: nextWeek } })).said).toEqual([]);
  });

  it("an open account, and a window with no hosted account behind it, say nothing", async () => {
    expect((await strip({ lifecycleState: "active", planFacts: { state: "active" } })).said).toEqual([]);
    expect((await strip({ manageOffered: false, lifecycleState: "grace", planFacts: { state: "grace", graceUntil: UNTIL } })).said).toEqual([]);
  });
});
