/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { json } from "./account/account-harness";
import {
  act,
  closeMailPage,
  inboxPage,
  mountMailPage,
  prepareMailPage,
  scopedSyncResponse,
  tick,
} from "./fixtures/mounted-mail-page";

const initial = vi.hoisted(() => new Set<string>());
vi.mock("../../../packages/app/src/calendar/CalendarRail.js", async (original) => {
  initial.add("rail");
  return original();
});
vi.mock("../../../packages/app/src/settings/screener/SuggestSheet.js", async (original) => {
  initial.add("suggestion");
  return original();
});
const evaluated = vi.hoisted(() => new Set<string>());
vi.mock("../../../packages/app/src/calendar/CalendarBody.js", async (original) => {
  evaluated.add("calendar");
  return original();
});

vi.mock("../../../packages/app/src/write/Letter.js", async (original) => {
  evaluated.add("composer");
  return original();
});
vi.mock("../../../packages/app/src/write/editor/index.js", async (original) => {
  evaluated.add("editor");
  return original();
});
vi.mock("../../../packages/app/src/settings/place.js", async (original) => {
  evaluated.add("settings");
  return original();
});
vi.mock("../../../packages/app/src/settings/browser/GeneralSettings.js", async (original) => {
  evaluated.add("general");
  return original();
});
vi.mock("../../../packages/app/src/account/account/AccountPane.js", async (original) => {
  evaluated.add("account");
  return original();
});
vi.mock("../app/(product)/mailbox/AiSection.js", async (original) => {
  evaluated.add("ai");
  return original();
});
vi.mock("../../../packages/app/src/reader/body/LetterBody.js", async (original) => {
  evaluated.add("body");
  return original();
});
afterEach(closeMailPage);

async function launch() {
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("requestIdleCallback", () => 1);
  await prepareMailPage(
    {
      "GET /api/hello": () =>
        json({
          product: "ohmail",
          flavor: "managed",
          needsSetup: false,
          features: { calendar: true, ai: true },
        }),
      "GET /api/calendar/settings": () => scopedSyncResponse({ enabledAt: null, unconfigured: true }),
      "GET /api/sync": () => inboxPage(3),
    },
    false,
  );
  await mountMailPage();
  await act(() => vi.dynamicImportSettled());
  expect(document.querySelector(".ob-list")).toBeTruthy();
  expect([...evaluated]).toEqual([]);
}


it("opens the Ohbox before evaluating other views and loads each on its route", async () => {
  await launch();
  expect(initial).toEqual(new Set(["rail", "suggestion"]));
  async function open(path: string, view: string) {
    await act(async () => {
      window.location.hash = "#/" + path;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await tick(0);
    // A settings column can mount its own section on the following commit.
    await act(() => vi.dynamicImportSettled());
    await act(() => vi.dynamicImportSettled());
    expect(evaluated.has(view), path).toBe(true);
  }
  async function intent(target: Element | null, event: Event, view: string) {
    expect(target, view).toBeTruthy();
    expect(evaluated.has(view), view).toBe(false);
    await act(async () => {
      target!.dispatchEvent(event);
      await vi.dynamicImportSettled();
    });
    expect(evaluated.has(view), view).toBe(true);
  }
  const hover = () => new MouseEvent("pointerover", { bubbles: true });
  const focus = () => new FocusEvent("focusin", { bubbles: true });
  await intent(document.querySelector('.oh-switcher-entry[data-product="cal"], .oh-switcher-round, .oh-switcher-dot[data-product="cal"]'), hover(), "calendar");
  await intent(document.querySelector('[data-rail-id="settings"]'), hover(), "settings");
  expect(evaluated.has("general")).toBe(true);
  await open("cal/week", "calendar");
  await open("compose", "composer");
  await open("compose", "editor");
  await open("settings", "settings");
  await open("settings/general", "general");
  const row = (name: string) => [...document.querySelectorAll("[data-settings-menu] .oh-row")]
    .find((el) => el.textContent?.includes(name)) ?? null;
  await intent(row("Account"), focus(), "account");
  await intent(row("AI"), hover(), "ai");
  await open("settings/account", "account");
  await open("settings/ai", "ai");
  await open("ohbox/m/m1", "body");
}, 30_000);
