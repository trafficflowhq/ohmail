/** @vitest-environment jsdom */
/**
 * A SHORT WINDOW KEEPS THE LIST MOST OF ITS HEIGHT. A phone on its side, or a small window under 480 high: nothing the
 * frame stands above the list takes the room, and the list's column is one window tall, so a windowed list keeps a
 * bounded box and the page itself never scrolls. The frame is drawn in jsdom and laid out in Chromium under every
 * sheet the product page loads, as `rooms-in-a-browser.test.tsx` does.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Fragment } from "react";
import { CalendarRail as KitCalendarRail } from "@ohmail/ui/calendar";
import { RailFoot } from "@ohmail/ui/mail";
import { Frame } from "../../src/frame/Frame.js";
import { useNotice, useRailFoot } from "../../src/frame/commands.js";
import type { CalendarEntry, CalendarRailProps, PaneProps, PlaceEntry } from "../../src/frame/contract.js";
import { NONE } from "../../src/host/index.js";
import { TextProvider } from "../../src/text/index.js";
import { chromium, pageOf } from "../support/browser-page.js";
import { fakeHost, NO_ENGINE } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";
import { FRAME_WORDS } from "../support/frame-words.js";

function List(_: PaneProps) {
  return <div style={{ height: 3000 }}>the list</div>;
}
function Reading({ route }: PaneProps) {
  return <p>{route.open ? `the letter ${route.open}` : "nothing open"}</p>;
}
const ohbox: PlaceEntry = {
  id: "ohbox",
  body: "ohbox",
  rail: { group: "main", icon: "ohbox", label: "title" },
  panes: { kind: "columns", List, Reading },
};

type Room = { width: number; height: number; pointer: "coarse" | "fine" };

type Given = Parameters<typeof fakeHost>[0];
function drawn(room: Room, at: string, places: Given["places"] = { ohbox }, more: Partial<Given> = {}) {
  const { host } = fakeHost({
    engine: NO_ENGINE,
    service: "self",
    scope: "acct-1",
    places,
    ...more,
    stages: {},
    window: fakeWindow({ ...room, posture: "flat", reducedMotion: false }),
    address: fakeAddress(at),
  });
  render(
    <TextProvider
      locale="en"
      messages={{
        ...FRAME_WORDS.en,
        ...Object.fromEntries(Object.keys(places).map((id) => [id, { title: id }])),
        ohbox: { title: "Ohbox" },
      }}
      timeZone="Europe/Zurich"
    >
      <Frame host={host} />
    </TextProvider>,
  );
  const root = [...document.documentElement.attributes].map((a) => `${a.name}="${a.value}"`).join(" ");
  const html = document.body.innerHTML;
  act(() => cleanup());
  return { html, root };
}

type Browser = Awaited<ReturnType<typeof chromium.launch>>;
let browser: Browser | null = null;
beforeAll(async () => {
  Element.prototype.animate ??= () => ({ cancel() {} }) as unknown as Animation;
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

/** The list's column and the page, laid out in the room. */
async function list(room: Room) {
  const page = await browser!.newPage({ viewport: { width: room.width, height: room.height } });
  try {
    await page.setContent(pageOf(drawn(room, "#/ohbox")));
    return await page.evaluate(() => {
      const r = document.querySelector('section[aria-label="Messages"]')!.getBoundingClientRect();
      const dock = document.querySelector(".oh-dock:not([data-upright])")?.getBoundingClientRect();
      return {
        dockTop: dock?.top ?? null,
        top: r.top,
        bottom: r.bottom,
        height: r.height,
        window: innerHeight,
        page: document.documentElement.scrollHeight,
      };
    });
  } finally {
    await page.close();
  }
}

const SHORT: ReadonlyArray<readonly [string, Room]> = [
  ["a phone on its side, 844 by 390", { width: 844, height: 390, pointer: "coarse" }],
  ["a small window, 640 by 400", { width: 640, height: 400, pointer: "coarse" }],
  ["a short desktop window, 1024 by 460", { width: 1024, height: 460, pointer: "fine" }],
];

describe("a short window keeps the list most of the height", () => {
  for (const [name, room] of SHORT) {
    it(`${name}: nothing stands above the list to take its room`, async () => {
      const m = await list(room);
      if (room.width === 640) {
        expect(m.top, "something takes room above the list").toBeLessThanOrEqual(0.5);
        expect(m.dockTop, "the narrow layout has a dock at the foot").not.toBeNull();
        const dockTop = m.dockTop!;
        expect(dockTop, "the dock stays at the foot").toBeGreaterThanOrEqual(0.8 * m.window);
        expect(m.bottom, "the list runs under the dock").toBeLessThanOrEqual(dockTop + 0.5);
        expect(dockTop - m.bottom, "unused room between the list and dock").toBeLessThanOrEqual(12);
      } else {
        expect(m.dockTop).toBeNull();
        expect(m.height / m.window, "the list keeps under nine tenths of the window").toBeGreaterThanOrEqual(
          0.9,
        );
      }
    });
    it(`${name}: the list's column is one window tall, and the page does not scroll`, async () => {
      const m = await list(room);
      expect(m.bottom, "the list's column runs past the window").toBeLessThanOrEqual(m.window + 0.5);
      expect(m.page, "the page scrolls").toBeLessThanOrEqual(m.window);
    });
  }
});

describe("a rail with more in it than the window is high", () => {
  it.each([
    ["1280 by 800", { width: 1280, height: 800, pointer: "fine" }],
    ["1280 by 460", { width: 1280, height: 460, pointer: "fine" }],
  ] as const)(
    "at %s it has the window's height, and the wheel scrolls it wherever the pointer stands on it",
    async (_name, room) => {
      const page = await browser!.newPage({ viewport: { width: room.width, height: room.height } });
      try {
        await page.setContent(pageOf(drawn(room, "#/ohbox")));
        await page.evaluate(() => {
          const places = document.querySelector(".oh-rail-scroll")!;
          for (let i = 0; i < 60; i += 1) {
            const folder = document.createElement("div");
            folder.textContent = `Folder ${i}`;
            folder.style.cssText = "flex: none; height: 32px";
            places.append(folder);
          }
        });
        const at = () =>
          page.evaluate(() => Math.round(document.querySelector(".oh-rail-scroll")!.scrollTop));
        const rail = (await page.locator(".oh-rail").boundingBox())!;
        const places = (await page.locator(".oh-rail-scroll").boundingBox())!;
        expect(rail.height, "the rail stands as high as the window").toBeGreaterThan(0.9 * room.height);
        const seen: number[] = [await at()];
        for (const part of [0.15, 0.5, 0.9]) {
          await page.mouse.move(places.x + 60, places.y + places.height * part);
          await page.mouse.wheel(0, 120);
          await page.waitForTimeout(150);
          seen.push(await at());
        }
        for (let i = 1; i < seen.length; i += 1)
          expect(seen[i], `turn ${i} of the wheel`).toBeGreaterThan(seen[i - 1]!);
      } finally {
        await page.close();
      }
    },
    60_000,
  );
});

const none = () => undefined;
const FOOT = {
  pull: { label: "Neue Mail holen", busy: false, onPress: none },
  account: {
    name: "Anna Berger",
    address: "anna@mail.example",
    note: "1 Postfach",
    title: "Einstellungen",
    onPress: none,
  },
};
/** The list of a mailbox that needs its password again, in a rail with every place, the check for mail and the account. */
function Refused(_: PaneProps) {
  useNotice({
    kind: "mailboxPassword",
    title: "Melde dich erneut an, damit anna@mail.example wieder synchronisiert wird",
    line: "Der Mailserver hat das Passwort abgelehnt. Neue Mail kommt erst wieder an, wenn du dich angemeldet hast.",
    hot: true,
    acts: [
      { label: "Postfächer öffnen", onPress: none },
      { label: "Ausblenden", onPress: none },
    ],
  });
  useRailFoot(FOOT);
  return <div style={{ height: 3000 }}>the list</div>;
}

describe("a notice in the rail's foot", () => {
  it.each([
    [1440, 900],
    [1280, 720],
    [1280, 480],
  ])(
    "stands in the window with the check for mail and the account under it, %i by %i",
    async (width, height) => {
      const places = Object.fromEntries(
        (["ohbox", "news", "receipts", "screener", "later", "parked", "resurface"] as const).map((id) => [
          id,
          { ...ohbox, id, body: id, panes: { kind: "columns", List: Refused, Reading } },
        ]),
      ) as unknown as Parameters<typeof fakeHost>[0]["places"];
      const { html, root } = drawn({ width, height, pointer: "fine" }, "#/ohbox", places);
      const page = await browser!.newPage({ viewport: { width, height } });
      try {
        await page.setContent(pageOf({ html, root }));
        const inWindow = await page.evaluate(() => {
          const seen = (el: Element | null | undefined) => {
            const box = el!.getBoundingClientRect();
            const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
            return box.bottom <= innerHeight && top !== null && (el!.contains(top) || top.contains(el!));
          };
          const button = (name: string) =>
            [...document.querySelectorAll("nav button")].find((el) => el.textContent?.includes(name));
          const title = document.querySelector(".oh-notice-title")!.getBoundingClientRect();
          return {
            notice: title.top < innerHeight - 40,
            pull: seen(button("Neue Mail holen")),
            account: seen(button("Anna Berger")),
            places: document.querySelector(".oh-rail-scroll")!.clientHeight >= 100,
          };
        });
        expect(inWindow).toEqual({ notice: true, pull: true, account: true, places: true });
      } finally {
        await page.close();
      }
    },
  );

  it.each([540, 480])(
    "leaves the switch between mail and calendar whole in the calendar, 1280 by %i",
    async (height) => {
      const Rail = ({ switcher, notice }: CalendarRailProps) => (
        <KitCalendarRail
          label="Kalender"
          switcher={switcher}
          newEvent={{ label: "Neuer Termin", onPress: none }}
          mini={<div style={{ height: 220 }} />}
          places={<div style={{ height: 80 }} />}
          calendars={{ label: "Kalender", open: false, onToggle: none, accounts: [] }}
          foot={<RailFoot notice={notice} {...FOOT} />}
        />
      );
      const week = {
        id: "week",
        body: "calendar",
        rail: null,
        panes: { kind: "wide", Wide: Refused },
      } as unknown as PlaceEntry;
      const calendar = {
        Above: Fragment,
        Rail,
        places: {
          week,
          month: NONE,
          day: NONE,
          year: NONE,
          agenda: NONE,
          calsearch: NONE,
          frommail: NONE,
          calsettings: NONE,
        },
        stage: NONE,
        panels: { agenda: NONE, invitations: NONE },
        useWants: () => false,
      } as unknown as CalendarEntry;
      const room = { width: 1280, height, pointer: "fine" } as const;
      const { html, root } = drawn(room, "#/cal/week", { ohbox }, { calendar, products: "both" });
      const page = await browser!.newPage({ viewport: { width: 1280, height } });
      try {
        await page.setContent(pageOf({ html, root }));
        const cut = await page.evaluate(() => {
          const box = document.querySelector(".fr-calendar-switch")!;
          return {
            notice: document.querySelector(".fr-railnotice .oh-notice") !== null,
            by: box.scrollHeight - box.clientHeight,
            high: box.clientHeight >= 36,
          };
        });
        expect(cut).toEqual({ notice: true, by: 0, high: true });
      } finally {
        await page.close();
      }
    },
  );
});
