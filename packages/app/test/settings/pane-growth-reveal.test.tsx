/** @vitest-environment jsdom */
/**
 * When the selected section's own row grows, its ResizeObserver must rerun the reveal, so a taller row
 * does not fall out of a short viewport while scrollTop stays where it was.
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

/** The observers the component built, so a test can deliver a resize of one target. */
const built: StubbedObserver[] = [];

/** Stub that stores what it observes and delivers only when the changed target is observed. */
class StubbedObserver {
  private readonly seen = new Set<Element>();
  constructor(private readonly onResize: () => void) {
    built.push(this);
  }
  observe(target: Element): void {
    this.seen.add(target);
  }
  disconnect(): void {
    this.seen.clear();
  }
  resize(target: Element): void {
    if (this.seen.has(target)) this.onResize();
  }
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  built.length = 0;
});

/** About as the selected section: the row at top 150, height 40, in a viewport of height 200. */
function setup() {
  vi.stubGlobal("ResizeObserver", StubbedObserver);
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
  const row = container.querySelector<HTMLElement>('[aria-current="page"]')!;
  Object.defineProperty(row, "offsetTop", { configurable: true, value: 150 });
  Object.defineProperty(row, "offsetHeight", { configurable: true, value: 40 });
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 200 });
  scroller.scrollTop = 0;
  return { observer: built[0]!, row, scroller };
}

it("leaves the small selected row where it stands before any growth", () => {
  const { observer, scroller } = setup();
  observer.resize(scroller);
  expect(scroller.scrollTop).toBe(0);
});

it("keeps the grown selected row in view when its own height changes", () => {
  const { observer, row, scroller } = setup();
  observer.resize(scroller);
  expect(scroller.scrollTop).toBe(0);
  Object.defineProperty(row, "offsetHeight", { configurable: true, value: 80 });
  observer.resize(row);
  expect(scroller.scrollTop).toBe(110);
});
