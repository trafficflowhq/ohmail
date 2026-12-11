/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useState } from "react";
import type { OhmailEngine } from "@ohmail/client-engine";
import { impersonationSeenKey, useImpersonationFiled } from "@ohmail/app-logic/screener";
import { Dialog } from "@ohmail/ui/base";
import { Frame } from "../../src/frame/Frame.js";
import { ScreenerAbove, screenerPlace } from "../../src/screener/index.js";
import { fakeHost } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";
import { BESIDE, inWords, modelOf, screenerEngine } from "./screener-world.js";

const now = Date.UTC(2026, 10, 9, 12);
const day = 24 * 60 * 60 * 1000;
const scope = "acct-screener";
const seenKey = impersonationSeenKey(scope);
const label = "1 letter in Spam poses as a company.";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function mount({ covered = false, age = 1000 } = {}) {
  const engine = {
    autoFiled: async () => ({
      items: [
        {
          messageId: "first",
          filedAt: new Date(now - age).toISOString(),
          to: "ohmail/Quarantine",
          why: "impersonation",
          from: null,
          subject: "A letter",
          brand: null,
        },
      ],
      more: false,
    }),
  } as OhmailEngine;
  const { host } = fakeHost({
    engine: screenerEngine().engine,
    service: "self",
    scope,
    places: { screener: screenerPlace },
    stages: {},
    address: fakeAddress("#/screener"),
    window: fakeWindow("desktop"),
  });
  function Scene() {
    const [showCover, setCover] = useState(covered);
    const { notice } = useImpersonationFiled(engine, false, "", scope);
    return (
      <>
        <ScreenerAbove model={modelOf({ flushes: 0 }, { impersonationFiled: notice })} beside={BESIDE}>
          <Frame host={host} />
        </ScreenerAbove>
        <Dialog
          inline
          open={showCover}
          onClose={() => setCover(false)}
          title="Before the Screener"
          cancel={{ label: "Continue" }}
        />
      </>
    );
  }
  render(inWords(<Scene />));
  await tick(0);
}

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
const chip = () => screen.getByRole("button", { name: label });
const chosen = () =>
  within(screen.getByRole("group", { name: "Screener sections" })).getByRole("button", { pressed: true });

it("waits for the covering dialog to close before acknowledging the filing", async () => {
  await mount({ covered: true });
  expect(screen.getByRole("button", { name: label, hidden: true }).closest("[inert]")).toBeTruthy();
  await tick(7000);
  expect(localStorage.getItem(seenKey)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await tick(0);
  expect(chip().closest("[inert]")).toBeNull();
  expect(localStorage.getItem(seenKey)).not.toBeNull();
  await tick(7000);
  expect(screen.queryByRole("button", { name: label })).toBeNull();
});

it("lets a focused notice open its review after the dwell and restores focus when the review closes", async () => {
  await mount();
  const trigger = chip();
  act(() => trigger.focus());
  await tick(7000);
  expect(chip()).toBe(trigger);
  expect(document.activeElement).toBe(trigger);
  fireEvent.click(trigger);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Hide" }));
  expect(screen.queryByRole("button", { name: label })).toBeNull();
  expect(document.activeElement).toBe(chosen());
});

it("dismisses an overdue notice on blur without stealing the next control's focus", async () => {
  await mount();
  const trigger = chip();
  act(() => trigger.focus());
  await tick(7000);
  expect(chip()).toBe(trigger);
  const next = chosen();
  act(() => next.focus());
  expect(screen.queryByRole("button", { name: label })).toBeNull();
  expect(document.activeElement).toBe(next);
});

it("moves focus to the selected section if the focused filing reaches a day old", async () => {
  await mount({ age: day - 1000 });
  act(() => chip().focus());
  await tick(1000);
  expect(screen.queryByRole("button", { name: label })).toBeNull();
  expect(document.activeElement).toBe(chosen());
});
