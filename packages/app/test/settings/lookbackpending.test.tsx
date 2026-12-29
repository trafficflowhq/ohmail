/** @vitest-environment jsdom */
import { TextProvider, type Messages } from "../../src/text/index.js";
import { WindowSheet } from "../../src/settings/screener/WindowSheet.js";
import type { ScreenerWindow } from "../../src/settings/screener/model.js";
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import screenerEn from "../../messages/settings-screener.en.json" with { type: "json" };
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const WORDS: Messages = { ...settingsEn, ...screenerEn };
const GROUP = "How many days back the Screener looks";

function deferred() {
  let settle!: () => void;
  let refuse!: (why: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    settle = resolve;
    refuse = reject;
  });
  return { promise, settle, refuse };
}

afterEach(cleanup);

function sheet(set: (days: number | undefined, scope: "window" | "all_time") => Promise<unknown>) {
  const dial: ScreenerWindow = { days: 90, defaultDays: 90, scope: "window", note: null, set };
  render(
    <TextProvider locale="en" messages={WORDS} timeZone="UTC">
      <WindowSheet window={dial} />
    </TextProvider>,
  );
  return screen.getByRole("group", { name: GROUP });
}

it("says busy and disabled while the press saves and takes only that press", async () => {
  const hold = deferred();
  const set = vi.fn(() => hold.promise);
  const group = sheet(set);
  fireEvent.click(screen.getByRole("button", { name: "180" }));
  expect(group.getAttribute("aria-busy")).toBe("true");
  expect(group.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "365" }));
  expect(set).toHaveBeenCalledTimes(1);
  expect(set).toHaveBeenCalledWith(180, "window");
  await act(async () => hold.settle());
});

it("says not saved after a refusal and lets the next press through", async () => {
  const hold = deferred();
  const set = vi.fn(() => hold.promise);
  sheet(set);
  fireEvent.click(screen.getByRole("button", { name: "180" }));
  await act(async () => hold.refuse(new Error("refused")));
  const group = screen.getByRole("group", { name: GROUP });
  expect(group.hasAttribute("aria-busy")).toBe(false);
  expect(group.hasAttribute("aria-disabled")).toBe(false);
  expect(screen.getByRole("button", { name: "90 days" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText("Couldn't save that — try again.")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "365" }));
  expect(set).toHaveBeenCalledTimes(2);
  expect(set).toHaveBeenNthCalledWith(2, 365, "window");
  await act(async () => hold.settle());
});
