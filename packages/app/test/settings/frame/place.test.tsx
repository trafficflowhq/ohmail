/** @vitest-environment jsdom */
import { Report } from "@ohmail/ui/base";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { WindowSheet } from "../../../src/settings/screener/WindowSheet.js";
import { fakeMail } from "../../reader/support/fake-mail.js";
import { NO_ENGINE } from "../../support/fake-host.js";
import { chromium, pageOf } from "../../support/browser-page.js";
import { NeedsActionSheet } from "../../../src/settings/needs-action/index.js";
import { ACTING_WORDS, said } from "../acting/words.js";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_SCROLL_STEP } from "@ohmail/app-logic/keys";
import { keySheetOver } from "../../../src/keys/sheet/index.js";
import { Frame } from "../../../src/frame/Frame.js";
import type { PaneBodyProps } from "../../../src/settings/contract.js";
import type { PaneProps, PlaceEntry } from "../../../src/frame/contract.js";
import { NONE } from "../../../src/host/index.js";
import {
  PANE_IDS,
  type PaneId,
  type SettingsBeside,
  type SettingsPanes,
} from "../../../src/settings/contract.js";
import { paneOf } from "../../../src/settings/facts.js";
import { settingsPlace } from "../../../src/settings/place.js";
import { TextProvider, type Messages } from "../../../src/text/index.js";
import settingsEn from "../../../messages/settings.en.json" with { type: "json" };
import { AwaySettings } from "../../../src/settings/away/index.js";
import menuDe from "../../../messages/settings-menu.de.json" with { type: "json" };
import menuEn from "../../../messages/settings-menu.en.json" with { type: "json" };
import { FRAME_WORDS } from "../../support/frame-words.js";
import { fakeAddress, fakeWindow } from "../../support/fake-window.js";
import { madeOf, SETTINGS } from "./hosts.js";

const WORDS: Messages = {
  ...FRAME_WORDS.en,
  ...settingsEn,
  ...menuEn,
  ohbox: { title: "Ohbox" },
};
const mounted: PaneId[] = [];
const bodyOf = (id: PaneId) =>
  function Body() {
    useEffect(() => {
      mounted.push(id);
    }, []);
    return (
      <>
        <p>the {id} pane</p>
        {id === "general" ? (
          <label>
            Display name
            <input />
          </label>
        ) : null}
      </>
    );
  };
const ALL = Object.fromEntries(PANE_IDS.map((id) => [id, paneOf(id, { Body: bodyOf(id) })])) as SettingsPanes;
const ohbox: PlaceEntry = {
  id: "ohbox",
  body: "ohbox",
  rail: { group: "main", icon: "ohbox", label: "title" },
  panes: { kind: "wide", Wide: ({ route }: PaneProps) => <p>at {route.place}</p> },
};

/** The shell's way between sections, as the web's runs: through a leave hold a pane may set. */
function shellBeside(address: { visit(next: string): void }, startAt: PaneId | null = null) {
  const said = { asked: 0, hold: null as null | ((leave: () => void) => void) };
  const beside: SettingsBeside = {
    startAt,
    go(pane) {
      const leave = () => address.visit(pane === null ? "#/settings" : `#/settings/${pane}`);
      if (said.hold) {
        said.asked += 1;
        said.hold(leave);
      } else leave();
    },
  };
  /** A pane's leave hold, as its shell hook sets it. */
  const hold = (ask: (leave: () => void) => void) => {
    said.hold = ask;
    return () => {
      said.hold = null;
    };
  };
  return { said, beside, hold };
}

function mount(
  at: string,
  room: "desktop" | "fold" | "phone" = "desktop",
  setting = "W-d",
  panes: SettingsPanes = ALL,
  germanMenu = false,
  engine = NO_ENGINE,
  awayBody = () => "Back Monday",
) {
  const address = fakeAddress(at);
  const shell = shellBeside(address);
  const settings: PlaceEntry = {
    ...settingsPlace(panes, () => shell.beside),
    rail: { group: "more", icon: "settings", label: "title" },
  };
  const made = madeOf(SETTINGS[setting]!, {
    engine,
    address,
    window: fakeWindow(room),
    places: { ohbox, settings },
    overs: { keys: keySheetOver },
  });
  if (panes.away !== ALL.away) {
    const row = {
      enabled: false,
      body: "Back Monday",
      startsAt: null,
      endsAt: null,
      audience: "screened_in",
      throttle: "per_day",
      updatedAt: null,
    } as const;
    Object.assign(made.host.wires, {
      away: { state: async () => ({ ...row, body: awayBody() }), save: async () => row },
    });
  }
  render(
    <TextProvider
      locale="en"
      messages={germanMenu ? { ...WORDS, ...menuDe } : WORDS}
      timeZone="Europe/Zurich"
    >
      <Frame host={made.host} />
    </TextProvider>,
  );
  return { address, ...shell };
}
const menu = () => within(screen.getByRole("navigation", { name: settingsEn.settings.navAria }));
const entry = (name: string) => menu().getByRole("button", { name });
const section = (name: string) => screen.getByRole("region", { name });
const settingsRail = () =>
  within(screen.getByRole("navigation", { name: "Places" })).getByRole("button", { name: "Settings" });
const key = (key: string): boolean => fireEvent.keyDown(document.activeElement ?? document.body, { key });

beforeEach(() => {
  mounted.length = 0;
  localStorage.clear();
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
});
afterEach(cleanup);

describe("walking Settings with the keyboard", () => {
  it("names the settings section in the focus and scroll shortcuts", async () => {
    mount("#/settings");
    key("?");
    const sheet = within(await screen.findByRole("dialog", { name: /Keyboard shortcuts/ }));
    expect(sheet.getByText("Focus the settings section")).toBeTruthy();
    expect(sheet.getByText("Scroll the settings section")).toBeTruthy();
  });

  it("gives German shortcut instructions for the settings section", async () => {
    mount("#/settings", "desktop", "W-d", ALL, true);
    key("?");
    const sheet = within(await screen.findByRole("dialog", { name: /Keyboard shortcuts/ }));
    expect(sheet.getByText("Wechsle zum Einstellungsbereich")).toBeTruthy();
    expect(sheet.getByText("Scrolle im Einstellungsbereich")).toBeTruthy();
  });

  it("refreshes Away on a completed account sync while the pane stays open", async () => {
    const mail = fakeMail([]);
    let drains = 0;
    mail.engine.drainsCompleted = () => drains;
    let body = "Back Monday";
    mount(
      "#/settings/away",
      "phone",
      "W-m",
      { ...ALL, away: paneOf("away", { Body: AwaySettings }) },
      false,
      mail.engine,
      () => body,
    );
    const input = await screen.findByDisplayValue(body);
    body = "Back Wednesday";
    await act(async () => {
      drains++;
      mail.putBody("other", {});
    });
    expect(screen.getByDisplayValue(body)).toBe(input);
  });

  it.each([false, true])("refreshes Away on focus and protects local edits (edited %s)", async (edited) => {
    let body = "Back Monday";
    mount(
      "#/settings/away",
      "phone",
      "W-m",
      { ...ALL, away: paneOf("away", { Body: AwaySettings }) },
      false,
      NO_ENGINE,
      () => body,
    );
    const input = await screen.findByDisplayValue(body);
    if (edited) fireEvent.change(input, { target: { value: "My reply" } });
    body = "Back Friday";
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(screen.getByDisplayValue(edited ? "My reply" : body)).toBe(input);
    if (edited) expect(screen.getByText(settingsEn.away.changedElsewhere)).toBeTruthy();
  });

  it("offers one Save and Discard area for edits in a narrow web window", async () => {
    mount("#/settings/away", "phone", "W-m", { ...ALL, away: paneOf("away", { Body: AwaySettings }) });
    const audience = await screen.findByRole("radio", { name: settingsEn.away.everyone });
    const save = () => screen.queryAllByRole("button", { name: settingsEn.away.save });
    expect(save()).toHaveLength(0);
    fireEvent.click(audience);
    expect(save()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: settingsEn.away.leaveDiscard }));
    expect(save()).toHaveLength(0);
    expect(audience.getAttribute("aria-checked")).toBe("false");
  });

  it("opens a different section at the top after scrolling General", () => {
    mount("#/settings", "desktop", "W-m");
    section("General").scrollTop = 420;
    fireEvent.click(entry("Screener"));
    expect(section("Screener").scrollTop).toBe(0);
  });

  it("enters on General and walks the menu without going past either end", () => {
    mount("#/settings");
    const items = menu().getAllByRole("button");
    expect(items.length).toBeGreaterThan(2);
    expect(items[0]).toBe(entry("General"));
    expect(items[0]?.getAttribute("aria-current")).toBe("page");

    key("ArrowDown");
    expect(document.activeElement).toBe(items[0]);
    key("ArrowDown");
    expect(document.activeElement).toBe(items[1]);
    key("ArrowUp");
    expect(document.activeElement).toBe(items[0]);
    key("ArrowUp");
    expect(document.activeElement).toBe(items[0]);
    for (const _item of items) key("ArrowDown");
    expect(document.activeElement).toBe(items.at(-1));
    key("ArrowDown");
    expect(document.activeElement).toBe(items.at(-1));
  });

  it("can move right from the rail through the current entry to a named, scrollable section", () => {
    mount("#/settings/rules");
    settingsRail().focus();
    key("ArrowRight");
    expect(document.activeElement).toBe(entry("Rules"));
    const rules = section("Rules");
    const reveal = vi.fn();
    rules.scrollIntoView = reveal;
    key("ArrowRight");
    expect(document.activeElement).toBe(rules);
    expect(rules.tabIndex).toBe(-1);
    expect(reveal).toHaveBeenCalledWith({ block: "nearest" });
    expect(rules.scrollTop).toBe(0);
    key("ArrowDown");
    expect(rules.scrollTop).toBe(READER_SCROLL_STEP);
    key("ArrowUp");
    expect(rules.scrollTop).toBe(0);
  });

  it("Escape and Left come back to the active menu row and then reach the rail", () => {
    mount("#/settings");
    key("ArrowDown");
    key("ArrowRight");
    expect(document.activeElement).toBe(section("General"));
    key("Escape");
    expect(document.activeElement).toBe(entry("General"));
    key("Escape");
    expect(document.activeElement).toBe(settingsRail());

    key("ArrowRight");
    expect(document.activeElement).toBe(entry("General"));
    key("ArrowRight");
    expect(document.activeElement).toBe(section("General"));
    key("ArrowLeft");
    expect(document.activeElement).toBe(entry("General"));
    key("ArrowLeft");
    expect(document.activeElement).toBe(settingsRail());
  });

  it("leaves the arrows with an input in the open section", () => {
    mount("#/settings");
    const input = screen.getByRole("textbox", { name: "Display name" });
    const general = section("General");
    input.focus();
    for (const arrow of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]) {
      expect(key(arrow)).toBe(true);
      expect(document.activeElement).toBe(input);
    }
    expect(general.scrollTop).toBe(0);
  });

  it("opens the focused menu entry and returns to it on one column through the existing leave hold", () => {
    const { address, hold, said } = mount("#/settings", "phone");
    key("ArrowDown");
    expect(document.activeElement).toBe(entry("General"));
    key("ArrowDown");
    expect(document.activeElement).toBe(entry("Notifications"));
    key("ArrowRight");
    expect(address.read()).toBe("#/settings/notifications");
    expect(document.activeElement).toBe(section("Notifications"));

    let leave: (() => void) | undefined;
    const release = hold((go) => {
      leave = go;
    });
    key("Escape");
    expect(said.asked).toBe(1);
    expect(address.read()).toBe("#/settings/notifications");
    expect(document.activeElement).toBe(section("Notifications"));
    act(() => leave?.());
    expect(address.read()).toBe("#/settings");
    expect(document.activeElement).toBe(entry("Notifications"));

    release();
    key("Enter");
    expect(document.activeElement).toBe(section("Notifications"));
    key("ArrowLeft");
    expect(address.read()).toBe("#/settings");
    expect(document.activeElement).toBe(entry("Notifications"));
  });
});

describe("Settings as a place, over the fake host", () => {
  it("on two columns draws the menu beside the section the route names, that entry the current page", () => {
    mount("#/settings/rules");
    expect(screen.getByText("the rules pane")).toBeTruthy();
    expect(entry("Rules").getAttribute("aria-current")).toBe("page");
    expect(entry("General").getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("heading", { name: "Rules" })).toBeTruthy();
  });

  it("lists the setting's sections in their groups, and nothing a host withholds", () => {
    mount("#/settings");
    const names = menu()
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    expect(names).toEqual(["General", "Notifications", "Rules", "Tags", "About ohmail"]);
    expect(
      menu()
        .getAllByRole("heading")
        .map((h) => h.textContent),
    ).toEqual(["Settings", "Mail", "About"]);
  });

  it("an unknown or unlisted section shows General on two columns and the menu on one", () => {
    for (const at of ["#/settings/nowhere", "#/settings/screener"]) {
      mount(at);
      expect(screen.getByText("the general pane"), at).toBeTruthy();
      cleanup();
      mount(at, "phone");
      expect(menu().getAllByRole("button").length, at).toBe(5);
      expect(screen.queryByText(/ pane$/), at).toBeNull();
      cleanup();
    }
  });

  it("a section whose wires are all none is never mounted, whatever the address says", () => {
    mount("#/settings/screener");
    expect(mounted).toEqual(["general"]);
    expect(menu().queryByRole("button", { name: "Screener" })).toBeNull();
  });

  it("on a phone a section stands over the menu with the way back, and the dock gives way to it", () => {
    const { address } = mount("#/settings/tags", "phone");
    expect(screen.getByText("the tags pane")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: settingsEn.settings.navAria })).toBeNull();
    expect(
      screen.queryByRole("navigation", { name: "Places" }),
      "the dock stands under the section",
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: settingsEn.settings.back }));
    expect(address.read()).toBe("#/settings");
    expect(menu().getAllByRole("button").length).toBe(5);
    expect(
      screen.getByRole("navigation", { name: "Places" }),
      "the dock at rest under the menu",
    ).toBeTruthy();
  });

  it("a section holding unsaved words asks before a menu press leaves it, and leaves once the ask says so", () => {
    const { said, hold, address } = mount("#/settings/rules");
    let leave: (() => void) | null = null;
    const release = hold((go) => {
      leave = go;
    });
    fireEvent.click(entry("Tags"));
    expect(said.asked).toBe(1);
    expect(screen.getByText("the rules pane")).toBeTruthy();
    act(() => leave!());
    expect(address.read()).toBe("#/settings/tags");
    expect(screen.getByText("the tags pane")).toBeTruthy();
    release();
  });

  it("the way back on a phone goes through the same hold", () => {
    const { said, hold } = mount("#/settings/rules", "phone");
    hold(() => undefined);
    fireEvent.click(screen.getByRole("button", { name: settingsEn.settings.back }));
    expect(said.asked).toBe(1);
    expect(screen.getByText("the rules pane")).toBeTruthy();
  });

  it("mounts one body per section: the one that stands", () => {
    mount("#/settings/about", "desktop", "W-m");
    expect(mounted).toEqual(["about"]);
  });

  it("a section nothing registers is neither listed nor drawn", () => {
    mount("#/settings/about", "desktop", "W-d", { ...ALL, about: NONE } as SettingsPanes);
    expect(menu().queryByRole("button", { name: "About ohmail" })).toBeNull();
    expect(screen.getByText("the general pane")).toBeTruthy();
  });
});

// Load the same faces as the product without making a network request from the test page.
const fontDir = resolve("packages/tokens/src/design");
const fonts = readFileSync(resolve(fontDir, "fonts.css"), "utf8").replace(
  /url\("([^"]+)"\)/g,
  (_, file: string) =>
    `url(data:font/woff2;base64,${readFileSync(resolve(fontDir, file)).toString("base64")})`,
);

async function loadSettings(page: import("@playwright/test").Page, room: "desktop" | "fold" | "phone") {
  const html = document.body.innerHTML;
  const root = `data-device="${room}" data-touch="${room === "desktop" ? "0" : "1"}"`;
  await page.setContent(
    pageOf({ html, root }, fonts, [
      "packages/app/src/settings/settings-menu.css",
      "packages/app/src/settings/needs-action/needs-action.css",
    ]),
  );
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    return (await document.fonts.load('16px "Hanken Grotesk"')).length;
  });
  expect(loaded).toBeGreaterThan(0);
}

for (const lang of ["en", "de"] as const) {
  it(`keeps Action settings and the entire sender hint in the available column in ${lang}`, async () => {
    const read = async () => ({ on: true, screened: false, aiEnabled: true, excluded: [], recent: [] });
    const Body = ({ sheet }: PaneBodyProps) => (
      <TextProvider locale={lang} messages={ACTING_WORDS[lang]} timeZone="Europe/Zurich">
        <NeedsActionSheet needsAction={{ read, change: read, metered: true }} sheet={sheet} />
      </TextProvider>
    );
    const pane = { ...paneOf("needs-action", { Body, hasFoot: true }), listed: () => true };
    // Include the desktop during a resize as well as the settled icon rail and phone.
    const widths = { desktop: [1280, 1100, 800, 720], fold: [1024, 800, 720, 700], phone: [390, 360, 320] };
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      for (const room of ["desktop", "fold", "phone"] as const) {
        mount(
          "#/settings/needs-action",
          room,
          "W-d",
          { ...ALL, "needs-action": pane },
          false,
          fakeMail([]).engine,
        );
        await screen.findByText(said(lang, "settingsScreener", "needsAction.description"));
        await loadSettings(page, room);
        for (const width of widths[room]) {
          await page.setViewportSize({ width, height: 820 });
          const fit = await page.locator(".oh-addpanel").evaluate((row) => {
            const field = row.querySelector("input")!;
            const input = field.getBoundingClientRect();
            const button = row.querySelector("button")!.getBoundingClientRect();
            const sheet = row.closest(".oh-sheet")!.querySelector(".oh-sheet-scroll")!;
            const style = getComputedStyle(field);
            const hint = getComputedStyle(field, "::placeholder");
            const example = document.createElement("span");
            example.style.cssText = "position:absolute;white-space:pre;visibility:hidden";
            for (const prop of [
              "font-family",
              "font-size",
              "font-weight",
              "font-style",
              "font-stretch",
              "font-variation-settings",
              "font-feature-settings",
              "letter-spacing",
            ]) {
              example.style.setProperty(prop, hint.getPropertyValue(prop) || style.getPropertyValue(prop));
            }
            example.textContent = field.placeholder;
            field.parentElement!.append(example);
            const needed = example.getBoundingClientRect().width;
            example.remove();
            const available =
              field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
            return {
              inside:
                sheet.getBoundingClientRect().right <= innerWidth && sheet.scrollWidth <= sheet.clientWidth,
              usable: input.width >= 130 && row.getBoundingClientRect().right <= innerWidth,
              button: button.right <= row.getBoundingClientRect().right,
              hint: needed > 0 && needed <= available,
            };
          });
          expect
            .soft(fit, `${room} ${width}`)
            .toEqual({ inside: true, usable: true, button: true, hint: true });
        }
        cleanup();
      }
    } finally {
      await browser.close();
    }
  }, 30_000);
}

it("keeps every German Screener time option inside the phone sheet", async () => {
  const Body = () => (
    <TextProvider locale="de" messages={ACTING_WORDS.de} timeZone="Europe/Zurich">
      <WindowSheet window={{ days: 90, defaultDays: 90, scope: "window", note: null, set: async () => {} }} />
    </TextProvider>
  );
  const screener = { ...paneOf("screener", { Body }), listed: () => true };
  mount("#/settings/screener", "phone", "W-d", { ...ALL, screener });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await loadSettings(page, "phone");
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 820 });
      const fits = await page.locator(".oh-settingssheet .oh-seg").evaluate((track) => {
        const line = track.closest(".oh-settingline")!.getBoundingClientRect();
        return [track, ...track.querySelectorAll("button")].every((part) => {
          const box = part.getBoundingClientRect();
          return box.left >= line.left && box.right <= line.right;
        });
      });
      expect.soft(fits, String(width)).toBe(true);
    }
  } finally {
    await browser.close();
  }
}, 30_000);

it.each(["en", "de"] as const)(
  "keeps exclusion confirmations on one line beside Undo in %s",
  async (lang) => {
    const text = (key: string) =>
      said(lang, "settingsScreener", "needsAction." + key).replace("{value}", "mail.paperbird.example");
    const undo = { label: text("undo"), onPress: () => {} };
    render(
      <div className="fr-report">
        <Report undo={undo}>{text("includedReport")}</Report>
        <Report undo={undo}>{text("excludedReport")}</Report>
      </div>,
    );
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await loadSettings(page, "phone");
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".fr-report").evaluate((node) => {
        node.parentElement!.className = "fr-frame";
        node.parentElement!.dataset.rail = "dock";
      });
      const lines = await page.locator(".oh-report-said").evaluateAll((items) =>
        items.map((item) => {
          const range = document.createRange();
          range.selectNodeContents(item);
          return new Set(
            [...range.getClientRects()].filter((rect) => rect.width > 0).map((rect) => Math.round(rect.top)),
          ).size;
        }),
      );
      expect(lines).toEqual([1, 1]);
    } finally {
      await browser.close();
    }
  },
);
