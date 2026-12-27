/** @vitest-environment jsdom */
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

function expectLines(locale: "en" | "de", list: { name: string; line: string }[]) {
  expect(list.length).toBeGreaterThan(0);
  for (const { name, line } of list) {
    expect(name.trim()).not.toBe("");
    const general = locale === "de" ? "Allgemein" : "General";
    const language = locale === "de" ? "Deutsch" : "English";
    // This fixture has a locale but no mirror from which to read tags or any other account facts.
    expect(line, name).toBe(name === general ? language : "");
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

describe("each host shows only known values", () => {
  for (const setting of Object.keys(SETTINGS))
    for (const room of ["desktop", "phone"] as const)
      for (const locale of ["en", "de"] as const)
        it(`${setting} on a ${room} in ${locale}`, () => {
          mountHost(setting, room, locale);
          expectLines(locale, entries(locale));
        });
});

describe("calendar entries wait for values", () => {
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
      locale,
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

  it("Storage waits for its figures", () => {
    const pane = storagePane({ useDoor: () => fakeStorageDoor({ figures: null }), factor: () => null });
    render(
      <TextProvider locale="en" messages={WORDS.en}>
        <SettingsMenu menu={[pane]} current={null} go={() => {}} />
      </TextProvider>,
    );
    expect(row("Storage").textContent).toBe("Storage");
  });

  it("Help waits for report preferences", () => {
    const panes = mailPanes({ ...NO_PANE_PARTS, help: () => null });
    if (panes.help === NONE) throw new Error("missing pane");
    render(
      <TextProvider locale="de" messages={WORDS.de}>
        <SettingsMenu menu={[panes.help]} current={null} go={() => {}} />
      </TextProvider>,
    );
    expect(row("Hilfe & Kontakt").textContent).toBe("Hilfe & Kontakt");
  });

  it("Account names the signed-in account behind the mounted mailbox, as on a desktop", () => {
    const pane = accountPane({ useDoor: () => ({}) as AccountDoor, password: NONE });
    const frame = {
      api: {
        host: {
          engine: {},
          session: {
            account: "acct-1",
            scope: "mailbox-1",
            scopeAccount: "acct-1",
            mirrorAccount: "this-computers-own",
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

  it("Account stays blank where the mirror is another account's", () => {
    const pane = accountPane({ useDoor: () => ({}) as AccountDoor, password: NONE });
    const frame = {
      api: {
        host: {
          engine: {},
          session: {
            account: "acct-2",
            scope: "mailbox-1",
            scopeAccount: null,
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
    expect(row("Account").textContent).toBe("Account");
  });
});

it.each(["en", "de"] as const)("shows the supplied value for every section in %s", (locale) => {
  const ids: readonly SettingsPaneId[] = [...PANE_IDS, "calaccounts", "calview", "calmail"];
  const menu = ids.map((id) => ({
    ...paneOf("about", { Body: () => null }),
    id,
    useSummary: () => ({ value: id }),
  }));
  render(
    <TextProvider locale={locale} messages={WORDS[locale]}>
      <SettingsMenu menu={menu} current={null} go={() => {}} />
    </TextProvider>,
  );
  expect(
    entries(locale)
      .map((entry) => entry.line)
      .sort(),
  ).toEqual([...ids].sort());
});
