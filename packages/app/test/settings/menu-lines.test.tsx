/** @vitest-environment jsdom */
/**
 * EVERY ENTRY OF THE SETTINGS LIST HAS ITS LINE: a name and, under it, one line that says something of the section,
 * on every host's menu, in both languages, on a phone and on a computer. A section whose state is in memory says it;
 * one with nothing in memory says what it holds, never a key and never an empty line.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Frame } from "../../src/frame/Frame.js";
import type { PaneProps, PlaceEntry } from "../../src/frame/contract.js";
import { FrameContext, type FrameInner } from "../../src/frame/commands.js";
import { accountPane } from "../../src/account/account/pane.js";
import type { AccountDoor } from "../../src/account/account/model.js";
import { storagePane } from "../../src/account/storage/pane.js";
import { fakeStorageDoor } from "../account/storage/fake-door.js";
import { NONE } from "../../src/host/index.js";
import { mailPanes, NO_PANE_PARTS } from "../../src/mail/panes.js";
import {
  PANE_IDS,
  type PaneId,
  type SettingsBeside,
  type SettingsPane,
  type SettingsPaneId,
  type SettingsPanes,
} from "../../src/settings/contract.js";
import { paneOf } from "../../src/settings/facts.js";
import { settingsPlace } from "../../src/settings/place.js";
import { SettingsMenu } from "../../src/settings/SettingsMenu.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import settingsEn from "../../messages/settings.en.json" with { type: "json" };
import settingsDe from "../../messages/settings.de.json" with { type: "json" };
import menuEn from "../../messages/settings-menu.en.json" with { type: "json" };
import menuDe from "../../messages/settings-menu.de.json" with { type: "json" };
import calEn from "../../messages/calsettings.en.json" with { type: "json" };
import calDe from "../../messages/calsettings.de.json" with { type: "json" };
import { FRAME_WORDS } from "../support/frame-words.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";
import { madeOf, SETTINGS } from "./frame/hosts.js";

const WORDS: Readonly<Record<"en" | "de", Messages>> = {
  en: { ...FRAME_WORDS.en, ...settingsEn, ...menuEn, ...calEn, ohbox: { title: "Ohbox" } },
  de: { ...FRAME_WORDS.de, ...settingsDe, ...menuDe, ...calDe, ohbox: { title: "Ohbox" } },
};

/** Every section registered with nothing in memory: no summary of its own. */
const ALL = Object.fromEntries(PANE_IDS.map((id) => [id, paneOf(id, { Body: () => null })])) as SettingsPanes;
const ohbox: PlaceEntry = {
  id: "ohbox",
  body: "ohbox",
  rail: { group: "main", icon: "ohbox", label: "title" },
  panes: { kind: "wide", Wide: ({ route }: PaneProps) => <p>at {route.place}</p> },
};

function mountHost(setting: string, room: "desktop" | "phone", locale: "en" | "de") {
  const address = fakeAddress("#/settings");
  const beside: SettingsBeside = { startAt: null, go: () => {} };
  const settings = settingsPlace(ALL, () => beside);
  const made = madeOf(SETTINGS[setting]!, { address, window: fakeWindow(room), places: { ohbox, settings } });
  render(
    <TextProvider locale={locale} messages={WORDS[locale]} timeZone="UTC">
      <Frame host={made.host} />
    </TextProvider>,
  );
}

/** Each entry of the list: its name and the words of its second line, the line the entry is described by. */
function entries(locale: "en" | "de"): { name: string; line: string }[] {
  const words = (locale === "en" ? settingsEn : settingsDe).settings as { navAria: string };
  const nav = screen.getByRole("navigation", { name: words.navAria });
  return within(nav)
    .getAllByRole("button")
    .filter((row) => row.closest("[data-settings-menu]") && row.hasAttribute("data-entry"))
    .map((row) => {
      const second = row.getAttribute("aria-describedby");
      return {
        name: row.getAttribute("aria-label") ?? "",
        line: second ? (document.getElementById(second)?.textContent ?? "").trim() : "",
      };
    });
}

function expectLines(list: { name: string; line: string }[]) {
  expect(list.length).toBeGreaterThan(0);
  for (const { name, line } of list) {
    expect(line, `${name} has no second line`).not.toBe("");
    expect(line, `${name} shows a key`).not.toMatch(/^[a-z]+([.-][a-zA-Z-]+)+$/);
  }
}

beforeEach(() => {
  try {
    localStorage.clear();
  } catch {
    /* storage blocked */
  }
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("every entry of each host's Settings list has a second line", () => {
  for (const setting of Object.keys(SETTINGS))
    for (const room of ["desktop", "phone"] as const)
      for (const locale of ["en", "de"] as const)
        it(`${setting} on a ${room} in ${locale}`, () => {
          mountHost(setting, room, locale);
          expectLines(entries(locale));
        });
});

describe("the calendar's entries have a second line", () => {
  const calendar = (id: SettingsPaneId, key: string): SettingsPane => ({
    id,
    group: "calendar",
    icon: "calendar",
    label: { namespace: "calsettings", key },
    listed: () => true,
    Body: () => null,
  });
  it.each(["en", "de"] as const)("in %s", (locale) => {
    render(
      <TextProvider locale={locale} messages={WORDS[locale]}>
        <SettingsMenu
          menu={[
            calendar("calaccounts", "accounts.title"),
            calendar("calview", "view.title"),
            calendar("calmail", "mail.title"),
          ]}
          current={null}
          calendarFirst
          go={() => {}}
        />
      </TextProvider>,
    );
    const rows = screen.getAllByRole("button").filter((row) => row.hasAttribute("data-entry"));
    expect(rows).toHaveLength(3);
    expectLines(
      rows.map((row) => ({
        name: row.getAttribute("aria-label") ?? "",
        line: document.getElementById(row.getAttribute("aria-describedby") ?? "")?.textContent?.trim() ?? "",
      })),
    );
  });
});

describe("a section whose state is in memory keeps saying it", () => {
  function row(name: string) {
    return screen.getByRole("button", { name });
  }

  it("Storage says what it holds until its figures are read", () => {
    const pane = storagePane({ useDoor: () => fakeStorageDoor({ figures: null }), factor: () => null });
    render(
      <TextProvider locale="en" messages={WORDS.en}>
        <SettingsMenu menu={[pane]} current={null} go={() => {}} />
      </TextProvider>,
    );
    expect(within(row("Storage")).getByText(menuEn.settingsMenu.lines.storage)).toBeTruthy();
  });

  it("Help says how to reach us", () => {
    const panes = mailPanes({ ...NO_PANE_PARTS, help: () => null });
    if (panes.help === NONE) throw new Error("missing pane");
    render(
      <TextProvider locale="de" messages={WORDS.de}>
        <SettingsMenu menu={[panes.help]} current={null} go={() => {}} />
      </TextProvider>,
    );
    expect(within(row("Hilfe & Kontakt")).getByText("Schreib uns · Diagnose")).toBeTruthy();
  });

  it("Account names the signed-in account where the mirror is that account's, as on a desktop", () => {
    const pane = accountPane({ useDoor: () => ({}) as AccountDoor, password: NONE });
    const frame = {
      api: {
        host: {
          engine: {},
          session: {
            account: "acct-1",
            scope: "mailbox-1",
            mirrorAccount: "acct-1",
            accountAddress: "person@example.test",
            accountDisplayName: "Robin Example",
          },
        },
      },
    } as unknown as FrameInner;
    render(
      <TextProvider locale="en" messages={WORDS.en}>
        <FrameContext.Provider value={frame}>
          <SettingsMenu menu={[pane]} current={null} go={() => {}} />
        </FrameContext.Provider>
      </TextProvider>,
    );
    expect(within(row("Account")).getByText("Robin Example")).toBeTruthy();
    expect(within(row("Account")).getByText("person@example.test")).toBeTruthy();
  });

  it("Account says what it holds where the mirror is another account's", () => {
    const pane = accountPane({ useDoor: () => ({}) as AccountDoor, password: NONE });
    const frame = {
      api: {
        host: {
          engine: {},
          session: {
            account: "acct-2",
            scope: "mailbox-1",
            mirrorAccount: "acct-1",
            accountAddress: "person@example.test",
            accountDisplayName: null,
          },
        },
      },
    } as unknown as FrameInner;
    render(
      <TextProvider locale="en" messages={WORDS.en}>
        <FrameContext.Provider value={frame}>
          <SettingsMenu menu={[pane]} current={null} go={() => {}} />
        </FrameContext.Provider>
      </TextProvider>,
    );
    expect(within(row("Account")).queryByText("person@example.test")).toBeNull();
    expect(within(row("Account")).getByText(menuEn.settingsMenu.lines.account)).toBeTruthy();
  });
});

it("names a line for every section the list can show, in both languages", () => {
  const ids: readonly SettingsPaneId[] = [...PANE_IDS, "calaccounts", "calview", "calmail"];
  const lines = (catalogue: typeof menuEn) => catalogue.settingsMenu.lines as Record<string, string>;
  for (const id of ids as readonly (PaneId | SettingsPaneId)[]) {
    expect(lines(menuEn)[id], `${id} in English`).toMatch(/\S/);
    expect(lines(menuDe as typeof menuEn)[id], `${id} in German`).toMatch(/\S/);
  }
  expect(Object.keys(lines(menuEn)).sort()).toEqual([...ids].sort());
  expect(Object.keys(lines(menuDe as typeof menuEn)).sort()).toEqual([...ids].sort());
});
