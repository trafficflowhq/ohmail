/** @vitest-environment jsdom */
/**
 * When the window shrinks, the reveal must follow the keyboard: the focused entry stays in view,
 * and only when the keyboard leaves the menu does the selected section come back.
 */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { PANE_IDS } from "../../src/settings/contract.js";
import { paneOf } from "../../src/settings/facts.js";
import { SettingsMenu } from "../../src/settings/SettingsMenu.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import notifyEn from "../../messages/settings-notifications.en.json" with { type: "json" };
import menuEn from "../../messages/settings-menu.en.json" with { type: "json" };

const WORDS: Messages = {
  settings: settingsEn.settings,
  settingsNotifications: notifyEn.settingsNotifications,
  settingsMenu: menuEn.settingsMenu,
};

/** The callback of the observer watching the scroller, delivered by the component's ResizeObserver stub. */
let deliver: () => void = () => {};

class Observer {
  constructor(callback: () => void) {
    deliver = callback;
  }
  observe() {}
  disconnect() {}
}

afterEach(() => {
  cleanup();
  deliver = () => {};
  vi.unstubAllGlobals();
});

/** Menu with General open: General sits at top 32, Rules at 640, both 60 tall. Viewport is 420. */
function mount() {
  vi.stubGlobal("ResizeObserver", Observer);
  const { container } = render(
    <TextProvider locale="en" messages={WORDS}>
      <SettingsMenu
        menu={PANE_IDS.map((id) => paneOf(id, { Body: () => null }))}
        current="general"
        go={() => {}}
      />
    </TextProvider>,
  );
  const scroller = container.querySelector<HTMLElement>(".settings-menu-scroll")!;
  let height = 420;
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => height });
  const general = container.querySelector<HTMLElement>('[aria-current="page"]')!;
  Object.defineProperty(general, "offsetTop", { configurable: true, value: 32 });
  Object.defineProperty(general, "offsetHeight", { configurable: true, value: 60 });
  const rules = container.querySelector<HTMLElement>('[data-entry][data-id="rules"]')!;
  Object.defineProperty(rules, "offsetTop", { configurable: true, value: 640 });
  Object.defineProperty(rules, "offsetHeight", { configurable: true, value: 60 });
  return { scroller, rules, shrink: (to: number) => (height = to) };
}

it("keeps the focused entry in view when the window shrinks", () => {
  const { scroller, rules } = mount();
  scroller.scrollTop = 300;
  rules.focus();
  deliver();
  expect(scroller.scrollTop).toBe(300);
  expect(document.activeElement).toBe(rules);
});

it("falls back to the selected section once the keyboard leaves the menu", () => {
  const { scroller, rules, shrink } = mount();
  scroller.scrollTop = 300;
  rules.focus();
  shrink(360);
  deliver();
  expect(scroller.scrollTop).toBe(400);
  rules.blur();
  deliver();
  expect(scroller.scrollTop).toBe(32);
});
