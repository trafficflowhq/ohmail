import { JSDOM } from "jsdom";
import { populateGlobal } from "vitest/environments";
import { readFileSync } from "node:fs";
import files from "../../../packages/app/messages/places.json";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterAll, afterEach, expect, it } from "vitest";
import { forgetActionSwitches } from "@ohmail/app-logic/action";
import { Frame } from "../../../packages/app/src/frame/Frame.js";
import {
  MailGround,
  mailPlaces,
  mailReader,
  mailSettings,
  NO_PANE_PARTS,
} from "../../../packages/app/src/mail/index.js";
import { TextProvider } from "../../../packages/app/src/text/index.js";
import { fakeMail } from "../../../packages/app/test/reader/support/fake-mail.js";
import { fakeHost } from "../../../packages/app/test/support/fake-host.js";
import { fakeAddress, fakeWindow } from "../../../packages/app/test/support/fake-window.js";
import { shellMessagesOnly } from "../vite.config.js";

// Load the Vite plugin in Node, then give the frame a window.
const dom = new JSDOM("<body></body>", { url: "https://mail.invalid", pretendToBeVisual: true });
const { keys, originals } = populateGlobal(globalThis, dom.window, { bindFunctions: true });
afterAll(async () => {
  // React schedules passive effects on the next turn, even after unmount.
  await new Promise<void>((done) => setImmediate(done));
  dom.window.close();
  for (const key of keys) Reflect.deleteProperty(globalThis, key);
  for (const [key, value] of originals) Reflect.set(globalThis, key, value);
});

afterEach(() => {
  cleanup();
  forgetActionSwitches();
});

function checkWords(value: unknown, path: string) {
  if (typeof value === "object" && value !== null) {
    expect(Object.keys(value).length, path).toBeGreaterThan(0);
    for (const [name, child] of Object.entries(value)) checkWords(child, path + "." + name);
  } else {
    expect(value, path).toMatch(/\S/);
  }
}

const settings = mailSettings({ ...NO_PANE_PARTS, screener: () => null });
const places = { ...mailPlaces(), settings };
const read = async () => ({ on: true, screened: false, excluded: [], recent: [], aiEnabled: true });

for (const locale of ["en", "de"] as const) {
  const catalogue = resolve(`apps/webapp/messages/${locale}.json`);
  const web = JSON.parse(readFileSync(catalogue, "utf8"));
  const load = shellMessagesOnly().load as (id: string) => string;
  const desktop = JSON.parse(load(catalogue));

  it(`keeps every mail destination and its view copy in ${locale}`, () => {
    const namespaces = new Set(["rail", "frame", "stream", "settingsScreener", "compose"]);
    // A deleted sentence can be missing in all three catalogues. Require the view's
    // entry points independently of parity, including the streams and the grouped blanks.
    const emptyTitles = new Set(["search", "drafts", "history", "trash", "folder"]);
    for (const place of Object.values(places)) {
      if (!place || place === "none") continue;
      namespaces.add(place.id);
      const view = desktop[place.id];
      if (place.rail) expect(view?.[place.rail.label], place.id).toMatch(/\S/);
      if (place.id === "write") {
        checkWords(desktop.compose.title, "compose.title");
        checkWords(desktop.frame.dock.write, "frame.dock.write");
        continue;
      }
      checkWords(view.title, place.id);
      if (place.id === "settings") continue;
      const empty =
        place.id === "news" || place.id === "receipts"
          ? view.stream.empty
          : emptyTitles.has(place.id)
            ? view.emptyTitle
            : view.empty;
      checkWords(empty, place.id + ".empty");
    }
    for (const name of namespaces) {
      const words = web[name];
      const file = Object.entries(files).find(([, names]) => names.includes(name))?.[0];
      const shared = JSON.parse(
        readFileSync(resolve(`packages/app/messages/${file}.${locale}.json`), "utf8"),
      );
      expect(desktop[name], name).toEqual(words);
      expect(shared[name], name).toEqual(words);
      checkWords(words, name);
    }
  });

  it(`renders the ${locale} Action row, empty list and settings with the bundled words`, async () => {
    const address = fakeAddress("#/action");
    const { host } = fakeHost({
      engine: fakeMail([]).engine,
      service: "self",
      account: "acct-1",
      scope: "acct-1",
      address,
      window: fakeWindow("desktop"),
      places,
      above: MailGround,
      features: { screener: { name: "screener", render: () => null } },
      wires: { screening: { readNeedsAction: read, changeNeedsAction: read } } as never,
      reader: mailReader({ body: () => null, look: "none" }),
    });
    const screen = render(
      <TextProvider locale={locale} messages={desktop} timeZone="UTC">
        <Frame host={host} />
      </TextProvider>,
    );
    const rail = within(await screen.findByRole("navigation", { name: web.frame.landmark.places }));
    await rail.findByRole("button", { name: web.action.title });
    await screen.findByRole("heading", { name: web.action.title });
    expect(screen.container.querySelector(".fr-list .oh-empty-label")?.textContent).toBe(web.action.empty);
    expect(screen.container.querySelector(".fr-reading [data-blank-column]")).toBeNull();
    fireEvent.click(rail.getByRole("button", { name: web.settings.title }));
    const menu = within(await screen.findByRole("navigation", { name: web.settings.navAria }));
    fireEvent.click(menu.getByText(web.settings.needsAction));
    await screen.findByText(web.settingsScreener.needsAction.description);
    expect(screen.getByRole("heading", { name: web.settings.needsAction })).toBeTruthy();
    expect(rail.getByRole("button", { name: web.action.title })).toBeTruthy();
  });
}
