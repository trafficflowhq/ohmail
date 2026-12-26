/** @vitest-environment jsdom */
/**
 * The reading column beside the calendar Settings menu names the section in its own name: "About ohcal" on a
 * calendar-only host, "About ohmail" where mail stands too.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { SettingsReading } from "../../src/settings/SettingsReading.js";
import type { SettingsPartProps } from "../../src/settings/SettingsList.js";
import { PANE_IDS, type SettingsPanes } from "../../src/settings/contract.js";
import { PANE_FACTS } from "../../src/settings/facts.js";
import { NONE } from "../../src/host/index.js";
import settingsDe from "../../messages/settings.de.json" with { type: "json" };
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import calsettingsDe from "../../messages/calsettings.de.json" with { type: "json" };
import calsettingsEn from "../../messages/calsettings.en.json" with { type: "json" };

afterEach(cleanup);

const PANES = Object.fromEntries(
  PANE_IDS.map((id) => [
    id,
    id === "about" ? { ...PANE_FACTS.about, id, listed: () => true, Body: () => null } : NONE,
  ]),
) as SettingsPanes;

const props = {
  route: { place: "calsettings", sub: "about" },
  plan: { columns: 2, device: "desktop", rail: "dock", size: "medium" },
  keysHere: false,
  panes: PANES,
  beside: { startAt: null, go: () => {} },
} as unknown as SettingsPartProps;

function frame(products: "calendar" | "both"): FrameInner {
  return { api: { host: { capabilities: { products } } } } as FrameInner;
}

function words(locale: "en" | "de"): Messages {
  return locale === "en"
    ? ({ ...(settingsEn as Messages), ...(calsettingsEn as Messages) } as Messages)
    : ({ ...(settingsDe as Messages), ...(calsettingsDe as Messages) } as Messages);
}

function tree(products: "calendar" | "both", locale: "en" | "de") {
  return (
    <TextProvider locale={locale} messages={words(locale)} timeZone="UTC">
      <FrameContext.Provider value={frame(products)}>
        <SettingsReading {...props} />
      </FrameContext.Provider>
    </TextProvider>
  );
}

describe("the calendar reading column names the about section as the calendar app does", () => {
  it("says About ohcal in English and Über ohcal in German on a calendar-only host", () => {
    const view = render(tree("calendar", "en"));
    expect(screen.getByRole("heading", { name: "About ohcal" })).toBeTruthy();
    view.rerender(tree("calendar", "de"));
    expect(screen.getByRole("heading", { name: "Über ohcal" })).toBeTruthy();
  });

  it("keeps About ohmail where mail stands too, on the calendar route", () => {
    render(tree("both", "en"));
    expect(screen.getByRole("heading", { name: "About ohmail" })).toBeTruthy();
  });
});
