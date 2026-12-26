/** @vitest-environment jsdom */
/**
 * With a short viewport the reveal must keep the selected section's own rows in view: it may still make
 * room for the entry beneath, but never hides the top of the selected section itself.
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
});

/** Reveal with a tall selected row (top 300, height 80) in a viewport of the given height. */
function revealIn(clientHeight: number): number {
  vi.stubGlobal("ResizeObserver", Observer);
  try {
    const { container } = render(
      <TextProvider locale="en" messages={WORDS}>
        <SettingsMenu
          menu={PANE_IDS.map((id) => paneOf(id, { Body: () => null }))}
          current="about"
          go={() => {}}
        />
      </TextProvider>,
    );
    const scroller = container.querySelector<HTMLElement>(".settings-menu-scroll")!;
    const selected = container.querySelector<HTMLElement>('[aria-current="page"]')!;
    Object.defineProperty(selected, "offsetTop", { configurable: true, value: 300 });
    Object.defineProperty(selected, "offsetHeight", { configurable: true, value: 80 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: clientHeight });
    scroller.scrollTop = 0;
    deliver();
    return scroller.scrollTop;
  } finally {
    vi.unstubAllGlobals();
  }
}

it("keeps the whole selected section in view when the viewport is short", () => {
  expect(revealIn(110)).toBe(300);
});

it("still shows the row beneath the selected section when there is room", () => {
  expect(revealIn(200)).toBe(260);
});
