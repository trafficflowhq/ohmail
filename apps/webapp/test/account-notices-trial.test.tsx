/** @vitest-environment jsdom */
/**
 * THE ACCOUNT'S NOTICES ON THE WEB NAME A TRIAL'S END IN ITS LAST TWO DAYS, beside the day after it and a failed
 * payment: the day the trial ends, the way to the subscription pane, and Hide. Earlier in the trial, and once the
 * account is paid, the frame is told nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { FrameContext, type FrameInner } from "../../../packages/app/src/frame/commands.js";
import type { FrameNotice } from "@ohmail/app/frame";
import { dayStamp } from "@ohmail/app-logic/text/format";
import en from "../messages/en.json";

(globalThis as unknown as { React: unknown }).React = React;
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
process.env.NEXT_PUBLIC_API_BASE = "/api";
const h = React.createElement;
const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> }).act;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const DAY = 24 * 60 * 60 * 1000;
const account = (lifecycle: Record<string, unknown>) => ({
  metered: true, access: "open", canAddMailbox: true, mailboxes: 1, lifecycle: { closedReason: null, ...lifecycle },
});

let access: unknown;
const realFetch = globalThis.fetch;
let host: HTMLDivElement;
let root: Root;
let said: readonly FrameNotice[] = [];
const go = vi.fn();

beforeEach(async () => {
  const { forgetAccess } = await import("../app/api-client");
  forgetAccess();
  globalThis.sessionStorage.clear();
  document.cookie = "tf_owner=acct_A; path=/";
  go.mockClear();
  said = [];
  globalThis.fetch = (async (url: RequestInfo | URL) =>
    String(url).includes("/account/access") ? json(access) : json({})) as typeof fetch;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  globalThis.fetch = realFetch;
  globalThis.sessionStorage.clear();
  document.cookie = "tf_owner=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
});

/** The web's account strip entry, called as the frame calls it: in a part of its own, under the frame's commands. */
async function notices(): Promise<readonly FrameNotice[]> {
  const { useAccountNotices } = await import("../app/(product)/mailbox/web-supplies");
  function Says(): null {
    said = useAccountNotices();
    return null;
  }
  const context = { api: { commands: { go } } } as unknown as FrameInner;
  await act(async () => {
    root.render(h(NextIntlClientProvider, {
      locale: "en", messages: en, timeZone: "UTC",
      children: h(FrameContext.Provider, { value: context }, h(Says)),
    }));
  });
  for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve(); });
  return said;
}

describe("the web's account notices", () => {
  it("a trial in its last two days: the day it ends, the way to the subscription pane, and Hide", async () => {
    const ends = new Date(Date.now() + DAY).toISOString();
    access = account({ state: "trialing", trialEndsAt: ends });
    const now = await notices();
    expect(now.map((n) => n.kind)).toEqual(["trial"]);
    expect(now[0]!.title).toBe(en.accountLifecycle.trialEnds.replace("{date}", dayStamp(ends)));
    expect(now[0]!.hot).toBeUndefined();
    expect(now[0]!.acts?.map((a) => a.label)).toEqual([en.frame.connection.act.billing, en.frame.notice.hide]);
    now[0]!.acts![0]!.onPress();
    expect(go).toHaveBeenCalledWith({ place: "settings", sub: "billing" });
    await act(async () => { said[0]!.acts![1]!.onPress(); });
    expect(said).toEqual([]);
  });

  it("earlier in the trial, and on a paid account, nothing is said", async () => {
    access = account({ state: "trialing", trialEndsAt: new Date(Date.now() + 7 * DAY).toISOString() });
    expect(await notices()).toEqual([]);
  });

  it.each([
    ["as the last two days begin", 2 * DAY + 60_000, []],
    ["after the trial's last minute", 60_000, ["trial"]],
  ] as const)("back in the tab %s, a plan paid meanwhile elsewhere is asked for and nothing is said", async (_, left, before) => {
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    try {
      access = account({ state: "trialing", trialEndsAt: new Date(start + left).toISOString() });
      expect((await notices()).map((n) => n.kind), "the premise").toEqual(before);
      access = account({ state: "active" });
      clock.mockReturnValue(start + 3 * 60_000);
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve(); });
      expect(said.map((n) => n.kind), "a paid account is told its trial ends").toEqual([]);
      expect(await notices()).toEqual([]);
    } finally {
      clock.mockRestore();
    }
  });

  it("the day after a trial's end is still said, with the day ohmail organizes until", async () => {
    const until = new Date(Date.now() + DAY / 2).toISOString();
    access = account({ state: "grace", graceUntil: until });
    const now = await notices();
    expect(now.map((n) => n.kind)).toEqual(["grace"]);
    expect(now[0]!.line).toBe(en.accountLifecycle.organizingUntil.replace("{date}", dayStamp(until)));
  });
});
