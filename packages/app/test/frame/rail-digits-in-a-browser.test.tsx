/** @vitest-environment jsdom */
/**
 * THE RAIL's DIGITS ARE SHOWN BY THE SHEET, NOT BY A STATE (the switch's point 65): the frame hands every numbered entry
 * its digit always, and the rail's sheet shows it in place of the entry's own key only while the keys are within the
 * rail; at rest the entry's own key stands as before. A focus moving into or out of the rail draws nothing again.
 * The frame's rail is drawn in jsdom, then laid out in Chromium under every sheet the product page loads.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Frame } from "../../src/frame/Frame.js";
import type { FramePlaces, PaneProps, PlaceEntry, PlaceRail } from "../../src/frame/contract.js";
import { TextProvider, type Messages } from "../../src/text/index.js";
import { chromium, pageOf } from "../support/browser-page.js";
import { fakeHost, NO_ENGINE } from "../support/fake-host.js";
import { fakeAddress, fakeWindow } from "../support/fake-window.js";
import { FRAME_WORDS } from "../support/frame-words.js";

import { Button } from "@ohmail/ui/base";
import { RailEntry, SettingLine, SettingsSheet } from "@ohmail/ui/mail";
import piles from "../../messages/piles.de.json";
import notifications from "../../messages/settings-notifications.de.json";
import screener from "../../messages/screener.de.json";
import write from "../../messages/write.de.json";
import { Quality } from "../../src/write/files/Quality.js";

function Wide({ route }: PaneProps) {
  return <p>at {route.place}</p>;
}
const place = (id: PlaceEntry["id"], rail: PlaceRail): PlaceEntry => ({
  id,
  body: id,
  rail,
  panes: { kind: "wide", Wide },
});
const PLACES: Partial<FramePlaces> = {
  ohbox: place("ohbox", {
    group: "main",
    icon: "ohbox",
    label: "title",
    keyHint: "o",
    keyLabel: "goOhbox",
    keyStands: true,
  }),
  news: place("news", {
    group: "main",
    icon: "ohbox",
    label: "title",
    keyHint: "g r",
    keyLabel: "goReads",
    keyStands: true,
  }),
};
const WORDS = {
  ...FRAME_WORDS.en,
  ohbox: { ...(FRAME_WORDS.en.ohbox as object), title: "Ohbox" },
  news: { title: "News" },
};

/* Every draw of a rail entry, counted where the frame takes the kit's entry from. */
const drawnEntries = vi.hoisted(() => ({ count: 0 }));
vi.mock("@ohmail/ui/mail", async (real) => {
  const kit = await real<typeof import("@ohmail/ui/mail")>();
  return {
    ...kit,
    RailEntry: (props: Parameters<typeof kit.RailEntry>[0]) => {
      drawnEntries.count += 1;
      return kit.RailEntry(props);
    },
  };
});

function drawn() {
  const { host } = fakeHost({
    engine: NO_ENGINE,
    service: "self",
    scope: "acct-1",
    window: fakeWindow("desktop"),
    address: fakeAddress("#/ohbox"),
    places: PLACES,
  });
  render(
    <TextProvider locale="en" messages={WORDS} timeZone="Europe/Zurich">
      <Frame host={host} />
    </TextProvider>,
  );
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

describe("the rail's digits", () => {
  it("a focus moving into the rail and out of it draws no entry again", () => {
    drawn();
    const entries = () => [...document.querySelectorAll<HTMLElement>('nav[aria-label="Places"] button')];
    const news = entries().find((b) => /News/.test(b.textContent ?? ""));
    expect(news, "the rail's entry").toBeDefined();
    const before = drawnEntries.count;
    act(() => news!.focus());
    act(() => news!.blur());
    expect(drawnEntries.count - before, "entries drawn again on focus in and out").toBe(0);
    act(() => cleanup());
  });

  it("laid out: at rest the entry's own key stands and no digit; with the keys in the rail the digit stands in its place", async () => {
    drawn();
    const root = [...document.documentElement.attributes].map((a) => `${a.name}="${a.value}"`).join(" ");
    const html = document.body.innerHTML;
    act(() => cleanup());
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent(pageOf({ html, root }));
    /* The face that prints keys on its controls, with a mouse: where an entry's own key stands at rest. */
    await page.evaluate(() => {
      document.documentElement.dataset.face = "mono";
      document.documentElement.dataset.touch = "0";
    });
    const keys = (place: string) =>
      page.evaluate((name) => {
        const entry = [...document.querySelectorAll<HTMLElement>('nav[aria-label="Places"] button')].find(
          (b) => b.textContent?.includes(name),
        )!;
        return [...entry.querySelectorAll("kbd")]
          .filter((k) => k.getBoundingClientRect().width > 0)
          .map((k) => k.textContent);
      }, place);
    expect(await keys("Ohbox"), "a single key at rest").toEqual(["o"]);
    expect(await keys("News"), "a navigation sequence at rest").toEqual([]);
    await page.evaluate(() => {
      [...document.querySelectorAll<HTMLElement>('nav[aria-label="Places"] button')]
        .find((b) => /Ohbox/.test(b.textContent ?? ""))!
        .focus();
    });
    expect(await keys("Ohbox"), "the single key gives way to the digit in the rail").toEqual(["1"]);
    expect(await keys("News"), "the keys in the rail").toEqual(["2"]);
    await page.close();
  });
});

afterEach(cleanup);

async function wordingAt(
  width: number,
  scheme: string,
  name: string,
  markup: string,
  check: (page: Awaited<ReturnType<Browser["newPage"]>>) => Promise<void>,
) {
  const page = await browser!.newPage({
    viewport: { width, height: 800 },
    colorScheme: scheme === "dark" ? "dark" : "light",
  });
  try {
    const device = width < 500 ? "phone" : "desktop";
    await page.setContent(
      pageOf(
        {
          html: markup,
          root: `data-device="${device}" data-touch="${device === "phone" ? 1 : 0}" data-scheme="${scheme}"`,
        },
        ".oh-root { padding: 12px; box-sizing: border-box }",
      ).replace('data-theme="light"', `data-theme="${scheme}"`),
    );
    const evidence = process.env.OHMAIL_COPY_EVIDENCE;
    if (evidence) await page.screenshot({ path: `${evidence}/${name}-${width}-${scheme}.png` });
    await check(page);
  } finally {
    await page.close();
  }
}

it.each([360, 390])("fits the German controls and draws the quality dot at %s pixels", async (width) => {
  const words = { ...write } as unknown as Messages;
  const { container } = render(
    <TextProvider locale="de" messages={words} timeZone="UTC">
      <div className="oh-root">
        <SettingsSheet>
          <SettingLine
            label={notifications.settingsNotifications.answer}
            toggle={{ on: false, onChange: () => {} }}
          />
        </SettingsSheet>
        <Button kind="ink">{screener.screener.junkSweepAction}</Button>
        <Button kind="quiet">{write.write.history.hide}</Button>
        <p data-quality>
          <Quality level="high" locked={false} onLevel={() => {}} />
        </p>
      </div>
    </TextProvider>,
  );
  await wordingAt(width, "light", "german-controls", container.innerHTML, async (page) => {
    for (const label of ["In Spam verschieben", "Zitate ausblenden", "Antwort auf Einladung"]) {
      const text = page.getByText(label, { exact: true });
      expect(await text.count()).toBe(1);
      const fits = await text.evaluate((node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const textBox = range.getBoundingClientRect();
        const row = node.closest("button, .oh-settingline")?.getBoundingClientRect();
        return (
          row !== undefined &&
          textBox.left >= row.left &&
          textBox.right <= row.right &&
          row.right <= innerWidth
        );
      });
      expect(fits, label).toBe(true);
    }
    expect(await page.locator("[data-quality] > .oh-dot").count()).toBe(1);
  });
});

it.each([
  [390, "light"],
  [390, "dark"],
  [1440, "light"],
  [1440, "dark"],
] as const)("shows readable German rail labels at %s pixels in %s mode", async (width, scheme) => {
  const { container } = render(
    <div className="oh-root">
      <nav lang="de" style={{ width: 145 }}>
        <span className="fr-railtarget" data-rail-id="later">
          <RailEntry kind="place" icon="later" count="2" wrapLabel>
            {piles.later.title}
          </RailEntry>
        </span>
        <span className="fr-railtarget" data-rail-id="resurface">
          <RailEntry kind="place" icon="resurface" count="2" wrapLabel>
            {piles.resurface.title}
          </RailEntry>
        </span>
      </nav>
    </div>,
  );
  await wordingAt(width, scheme, "german-rail", container.innerHTML, async (page) => {
    expect(
      await page
        .locator(".oh-railentry-name")
        .evaluateAll((names) => names.every((node) => node.scrollWidth <= node.clientWidth)),
    ).toBe(true);
  });
});
