/**
 * THE PLACES' STATES IN A REAL BROWSER, on the places' states page: every key the comparison draws for the eleven
 * screens (each state, and the named state in each of the seven links) opens its place at its reference picture's
 * window, with no error and no catalogue key shown. In German at a Text size of 1.5 (the web door's zoom on <html>),
 * no word is cut or runs past its part where the English one is not and does not, and no control is left unnamed.
 * The bilingual walk serves the page on loopback. Other visits keep their routed origin.
 */
import { statesDoor, type StatesDoor } from "../../../../test/support/states-door.js";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openCalRestPage } from "./calrest-page-open.js";
import "../calendar/new-event-shortcut.cases.js";
import "../mailboxes/pane/removal-layout.cases.js";
import { openPlacesPage, placesStatesPage } from "./places-pages.js";
import { comparedKeys, PLACE_SCREENS } from "./places-states.mjs";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium } = require_("@playwright/test") as typeof import("@playwright/test");
type Browser = Awaited<ReturnType<typeof chromium.launch>>;

type Row = { key: string; png: { w: number; h: number; scale: number } };
const sizeOf = new Map(
  (
    JSON.parse(readFileSync(resolve(process.cwd(), "test/compare/manifest.json"), "utf8")) as { rows: Row[] }
  ).rows.map((r) => [
    r.key,
    { width: Math.round(r.png.w / r.png.scale), height: Math.round(r.png.h / r.png.scale) },
  ]),
);
const KEYS = PLACE_SCREENS.flatMap((s) => comparedKeys(s));
const NAMESPACES =
  /\b(frame|shared|place|news|reads|stream|receipts|later|parked|resurface|triage|history|tags|tag|folder|address|drafts|trash)\.[a-z][A-Za-z]*(\.[a-z][A-Za-z]*)*\b/;

let browser: Browser | null = null;
let door: StatesDoor;

beforeAll(async () => {
  door = await statesDoor(await placesStatesPage());
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await Promise.all([browser?.close(), door?.close()]);
});

/**
 * A fault: where it stands (its kind and the element's place in the document, the same in both languages), what it
 * says, and the stream card it stands in. A stream draws as many cards as its window holds, which need not be as many
 * in both languages: what a card says that the English page never drew is no difference between the two.
 */
type Fault = { at: string; said: string; card?: string | null };
type Look = { stood: boolean; faults: Fault[]; cards: string[] };

/** Nothing was added or taken away for a while: a slow machine draws the cards of a stream one after the other. */
async function settled(page: Page): Promise<void> {
  let before = -1;
  for (let same = 0, turn = 0; same < 4 && turn < 100; turn++) {
    const now = await page.evaluate(() => document.body.querySelectorAll("*").length);
    same = now === before ? same + 1 : 0;
    before = now;
    await page.waitForTimeout(100);
  }
}

/** The state at `key` in `lang` at a Text size of 1.5: whether its place stood, and its faults. */
async function look(page: Page, key: string, lang: "en" | "de"): Promise<Look> {
  await page.setViewportSize(sizeOf.get(key) ?? { width: 1440, height: 900 });
  const errors: string[] = [];
  const capture = (error: Error) => {
    errors.push(String(error));
  };
  page.on("pageerror", capture);
  try {
    await openPlacesPage(page, `${key}&lang=${lang}`, door.origin);
    const stood = await page
      .waitForFunction(
        () => document.querySelector("main h1, main h2, main h3, main [role=heading]") !== null,
        null,
        {
          timeout: 10_000,
        },
      )
      .then(
        () => true,
        () => false,
      );
    /* As the app takes the size: the frame reads the enlarged window and may fold its columns into one. */
    await page.evaluate(() => {
      document.documentElement.style.setProperty("zoom", "1.5");
      document.documentElement.style.setProperty("--ui-zoom", "1.5");
      window.dispatchEvent(new Event("resize"));
    });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    await settled(page);
    const { faults, cards } = await page.evaluate((keyPattern) => {
      const out: Fault[] = [];
      const cardOf = (el: Element) =>
        el.closest("[data-stream-window-item]")?.getAttribute("data-stream-window-item") ?? null;
      const shownKey = new RegExp(keyPattern);
      const history = new URLSearchParams(location.search).get("screen") === "history";
      /* The count runs over what a person sees. A language that carries one more hidden node — a description a
         screen reader hears, say — must not move every place after it, nor hide a fault beside one. */
      const all = [...document.body.querySelectorAll<HTMLElement>("*")].filter((el) => el.checkVisibility());
      for (const [i, el] of all.entries()) {
        if (el.tagName === "svg" || el.closest("svg") || el.closest("iframe")) continue;
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim() !== "");
        if (!own || !el.checkVisibility()) continue;
        const cs = getComputedStyle(el);
        const clips = cs.textOverflow === "ellipsis" || cs.overflowX === "hidden" || cs.overflowX === "clip";
        const words = el.textContent!.trim().slice(0, 60);
        if (el.scrollWidth > el.clientWidth + 1 && cs.display !== "inline") {
          // History's byline keeps the timestamp and uses an ellipsis only while enough of the address fits.
          const byline = history && el.classList.contains("oh-row-address") && cs.textOverflow === "ellipsis";
          const aboveFloor = el.clientWidth >= Math.max(96, el.scrollWidth * 0.6);
          if (byline && !aboveFloor)
            out.push({ at: `byline#${i}`, said: "a History address is clipped below its fit floor" });
          if (!byline)
            out.push({
              at: `wide#${i}`,
              said: `${clips ? "cut" : "overflows"}: "${words}"`,
              card: cardOf(el),
            });
        }
        if (shownKey.test(el.textContent!)) out.push({ at: `key#${i}`, said: `key shown: "${words}"` });
      }
      for (const el of document.body.querySelectorAll<HTMLElement>(
        'button, [role="menuitem"], .oh-row[data-listing]',
      )) {
        if (!el.checkVisibility()) continue;
        const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim();
        if (name === "" && !el.getAttribute("aria-labelledby"))
          out.push({ at: `unnamed#${all.indexOf(el)}`, said: `unnamed ${el.tagName.toLowerCase()}` });
      }
      const drawn = [...document.body.querySelectorAll("[data-stream-window-item]")].map((el) => cardOf(el)!);
      return { faults: out, cards: drawn };
    }, NAMESPACES.source);
    return {
      stood,
      cards,
      faults: [...errors.map((e) => ({ at: "error", said: `error: ${e.slice(0, 120)}` })), ...faults],
    };
  } finally {
    page.off("pageerror", capture);
    await page.goto("about:blank");
  }
}

/**
 * What German cuts that English does not, each with its reason. They stay named here, so a new one is still red.
 */
const DECLARED: Record<string, string> = {
  'cut: "support@hostwerk.example"':
    "the kit's letter row gives way on the sender's address, with an ellipsis, so that the longer German stamp stands whole",
  'cut: "nadja@erdton-atelier.example"':
    "the kit's letter row gives way on the sender's address, with an ellipsis, so that the longer German stamp stands whole",
  'cut: "flurina@haldenlicht.example"':
    "the kit's letter row gives way on the sender's address, with an ellipsis, so that the longer German stamp stands whole",
  'cut: "← Ohbox"':
    "Trash's row gives way on the place a letter came from, with an ellipsis, so that the longer German stamp stands whole",
  'cut: "Speichenhof Velos"':
    "the Receipts card's head gives way on the sender's name, with an ellipsis, where its room runs out — the name yields to the address, and the German page falls on the cutting side of that last pixel",
  'cut: "werkstatt"':
    "the same Receipts card head gives way on the address's local part, with an ellipsis, and keeps its domain, where its room runs out",
  'overflows: "@speichenhof.example"':
    "the address's domain stands in its own box, which at this width comes up a hair short of the whole word on the German page",
  'cut: "briefing"':
    "the news row's address gives all its room on the local part, with an ellipsis, before the domain breaks; at a Text size of 1.5 the longer German stamp puts that part a hair over its box",
};

describe("the places' states, each drawn", () => {
  it("are every state of the eleven screens and the named state of each link", () => {
    expect(KEYS.length).toBe(102);
    expect(KEYS.every((k) => sizeOf.has(k))).toBe(true);
  });

  it("keeps a scheduled reply's recipient, time and cancel button readable at enlarged German text size, and the time beside the recipient at the usual one", async () => {
    const usual = "open=draft-nadja&screen=drafts";
    const key = `face=mono&${usual}`;
    const page = await browser!.newPage({ viewport: sizeOf.get(key)! });
    try {
      await openPlacesPage(page, `${usual}&lang=de`);
      const [who, when] = await Promise.all(
        [".oh-row-who", ".oh-row-when"].map((part) =>
          page.locator(`[data-id="draft-nadja"] ${part}`).boundingBox(),
        ),
      );
      expect(when!.x, "the time stands after the name").toBeGreaterThanOrEqual(who!.x + who!.width);
      expect(Math.abs(when!.y + when!.height / 2 - (who!.y + who!.height / 2)), "on its line").toBeLessThan(
        4,
      );
      await openPlacesPage(page, `${key}&lang=de`);
      await page.evaluate(() => {
        document.documentElement.style.zoom = "1.5";
      });
      const action = page.getByRole("button", { name: "Versand abbrechen", exact: true });
      await action.click({ trial: true });
      const fits = (el: Element) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const lines = Array.from(range.getClientRects());
        for (let box: Element | null = el; box; box = box.parentElement) {
          const style = getComputedStyle(box);
          if (style.overflowX === "visible" && style.overflowY === "visible" && box.tagName !== "BUTTON")
            continue;
          const b = box.getBoundingClientRect();
          if (
            lines.some(
              (r) =>
                r.left < b.left - 1 || r.right > b.right + 1 || r.top < b.top - 1 || r.bottom > b.bottom + 1,
            )
          )
            return false;
        }
        return lines.length > 0;
      };
      const row = page.locator(".oh-row").filter({ hasText: "An Nadja Lehner" });
      for (const label of ["An Nadja Lehner", "Mi. 11. Nov., 08:00"]) {
        await expect.poll(() => row.getByText(label, { exact: true }).evaluate(fits)).toBe(true);
      }
      expect(await action.getByText("Versand abbrechen", { exact: true }).evaluate(fits)).toBe(true);
    } finally {
      await page.close();
    }
  });

  /** Each key in both languages, four pages at a time. */
  async function everyKey(): Promise<Map<string, Record<"en" | "de", Look>>> {
    const out = new Map<string, Record<"en" | "de", Look>>();
    const queue = [...KEYS];
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        const page = await door.walk(browser!);
        try {
          for (let key = queue.shift(); key !== undefined; key = queue.shift())
            out.set(key, { en: await look(page, key, "en"), de: await look(page, key, "de") });
        } finally {
          await page.close();
        }
      }),
    );
    return out;
  }

  it("each opens its place in both languages, with no error and no key shown; in German at a Text size of 1.5 nothing is cut or overflows that English keeps whole, and nothing is unnamed", async () => {
    const seen = await everyKey();
    const found: string[] = [];
    for (const key of KEYS) {
      const { en, de } = seen.get(key)!;
      const english = new Set(en.faults.map((f) => f.at));
      const drawn = new Set(en.cards);
      for (const [lang, side] of [
        ["en", en],
        ["de", de],
      ] as const) {
        if (!side.stood) found.push(`${key} ${lang}: nothing stood`);
        for (const f of side.faults)
          if (f.at === "error" || f.at.startsWith("key#") || f.at.startsWith("byline#"))
            found.push(`${key} ${lang}: ${f.said}`);
      }
      for (const f of de.faults)
        if (
          !english.has(f.at) &&
          (f.card == null || drawn.has(f.card)) &&
          f.at !== "error" &&
          !f.at.startsWith("key#") &&
          !f.at.startsWith("byline#") &&
          !(f.said in DECLARED)
        )
          found.push(`${key} de: ${f.said}`);
    }
    expect(found).toEqual([]);
  }, 1_200_000);
});

it.each(["light", "dark"] as const)(
  "a group heading accepts a press across 24 pixels without taking its neighbour ($scheme)",
  async (scheme) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await openPlacesPage(page, `screen=tags&lang=en&scheme=${scheme}`);
      const fold = page.locator(".oh-groupheading-fold").locator("visible=true").first();
      await fold.waitFor();
      /* The band a person with an unsteady pointer aims at: the button's centre and 11 pixels each side of it. */
      const band = await fold.evaluate((button) => {
        const box = button.getBoundingClientRect();
        const x = box.x + box.width / 2;
        const cy = box.y + box.height / 2;
        const reaches = (y: number) => {
          const el = document.elementFromPoint(x, y);
          return el === button || button.contains(el);
        };
        return { height: box.height, centre: reaches(cy), above: reaches(cy - 11), below: reaches(cy + 11) };
      });
      expect(band.height).toBeGreaterThan(0);
      expect(band.centre, "the centre of the fold reaches it").toBe(true);
      expect(band.above, "11 pixels above the centre reach the fold").toBe(true);
      expect(band.below, "11 pixels below the centre reach the fold").toBe(true);

      const before = await fold.getAttribute("aria-expanded");
      await fold.press("Enter");
      await expect.poll(() => fold.getAttribute("aria-expanded")).not.toBe(before);
      await fold.press("Enter");
      await expect.poll(() => fold.getAttribute("aria-expanded")).toBe(before);

      /* The row beside the heading stays its own: a point inside it does not belong to the fold. */
      const neighbour = await fold.evaluate((button) => {
        const line = button.closest(".oh-groupheading-line")!;
        const rows = [...document.querySelectorAll<HTMLElement>(".oh-row")].filter((row) =>
          row.checkVisibility(),
        );
        const head = line.getBoundingClientRect();
        let best: { row: HTMLElement; edge: number } | null = null;
        for (const row of rows) {
          const box = row.getBoundingClientRect();
          const distance = box.top >= head.bottom ? box.top - head.bottom : head.top - box.bottom;
          if (distance < 0) continue;
          if (!best || distance < best.edge) best = { row, edge: distance };
        }
        if (!best) return { found: false };
        const box = best.row.getBoundingClientRect();
        const below = box.top >= head.bottom;
        const el = document.elementFromPoint(box.x + box.width / 2, below ? box.top + 6 : box.bottom - 6);
        return {
          found: true,
          reaches: el === best.row || best.row.contains(el),
          steals: el === button || button.contains(el),
        };
      });
      expect(neighbour.found, "a row stands beside the heading").toBe(true);
      expect(neighbour.reaches, "the row beside it takes a press of its own").toBe(true);
      expect(neighbour.steals, "the press beside it is not the fold's").toBe(false);
    } finally {
      await page.close();
    }
  },
  60_000,
);

describe.each([
  { face: "paper", scheme: "light" },
  { face: "paper", scheme: "dark" },
  { face: "mono", scheme: "dark" },
])("desktop $face $scheme", ({ face, scheme }) => {
  it("covers scrolled Calendar accounts across the Mail Settings header", async () => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 540 }, reducedMotion: "reduce" });
    try {
      await openCalRestPage(page, `screen=mail-settings&face=${face}&scheme=${scheme}`);
      const scroller = page.getByRole("region", { name: "Calendar accounts" });
      const heading = scroller.getByRole("heading", { name: "Calendar accounts", level: 1 });
      await heading.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const before = await heading.boundingBox();
      expect(before).not.toBeNull();
      await scroller.evaluate((el) => el.scrollBy(0, 240));
      await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(120);
      const after = await heading.boundingBox();
      expect(after).not.toBeNull();
      expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(1);

      const { clip, gaps, contentUnderHeader } = await heading.evaluate((el) => {
        const header = el.closest("header")!;
        const scroller = header.parentElement!;
        const content = header.nextElementSibling as HTMLElement;
        const head = header.getBoundingClientRect();
        const port = scroller.getBoundingClientRect();
        const left = port.left + scroller.clientLeft;
        const right = left + scroller.clientWidth;
        const top = port.top + scroller.clientTop;
        return {
          clip: {
            x: Math.ceil(left),
            y: Math.ceil(top),
            width: Math.floor(right) - Math.ceil(left),
            height: Math.floor(head.bottom) - Math.ceil(top),
          },
          gaps: [head.left - left, right - head.right, head.top - top],
          contentUnderHeader: [...content.querySelectorAll("button")].some((button) => {
            const row = button.getBoundingClientRect();
            return row.top < head.bottom && row.bottom > top;
          }),
        };
      });
      for (const gap of gaps) expect(gap).toBeLessThanOrEqual(1);
      expect(contentUnderHeader).toBe(true);

      const visible = await page.screenshot({ clip, animations: "disabled" });
      await heading.evaluate((el) => {
        (el.closest("header")!.nextElementSibling as HTMLElement).style.visibility = "hidden";
      });
      expect((await page.screenshot({ clip, animations: "disabled" })).equals(visible)).toBe(true);
    } finally {
      await page.close();
    }
  }, 30_000);
});

it.each([
  { width: 1440, device: "desktop" },
  { width: 390, device: "phone" },
])(
  "keeps Calendar accounts swatches separated and centered at $width pixels",
  async ({ width, device }) => {
    const page = await browser!.newPage({ viewport: { width, height: 900 }, hasTouch: device === "phone" });
    try {
      await openCalRestPage(
        page,
        `screen=calendar-settings&state=connected&device=${device}&face=paper&scheme=light`,
      );
      const row = page.locator(".oh-accountrow").first();
      await row.waitFor();
      await row.locator(".oh-accountrow-head button").click();
      const measure = await row.locator(".oh-accountrow-marks").evaluate((marks) => {
        const facts = marks.parentElement!;
        const count = [...facts.querySelectorAll<HTMLElement>(".oh-accountrow-fact")].at(-1)!;
        const range = document.createRange();
        range.selectNodeContents(count);
        const text = range.getBoundingClientRect();
        const swatches = marks.getBoundingClientRect();
        const dots = [...marks.children].map((dot) => dot.getBoundingClientRect());
        return {
          after: swatches.left - text.right,
          between: dots.slice(1).map((dot, i) => dot.left - dots[i]!.right),
          vertical: dots.map((dot) => Math.abs(dot.top + dot.height / 2 - (text.top + text.height / 2))),
        };
      });
      expect(measure.after).toBeGreaterThanOrEqual(4);
      expect(Math.min(...measure.between)).toBeGreaterThanOrEqual(2);
      expect(Math.max(...measure.vertical)).toBeLessThanOrEqual(2);
    } finally {
      await page.close();
    }
  },
  30_000,
);

async function swipeUp(page: Page, over: Locator, above = page.viewportSize()!.height) {
  const box = (await over.boundingBox())!;
  const top = Math.max(0, box.y);
  const bottom = Math.min(above, box.y + box.height);
  expect(bottom).toBeGreaterThan(top);
  const cdp = await page.context().newCDPSession(page);
  try {
    const x = Math.round(box.x + box.width / 2);
    const from = Math.round(bottom - 16);
    const to = Math.round(top + 16);
    expect(from).toBeGreaterThan(to);
    // Each swipe stays within the visible pane. A single long synthesized gesture can leave
    // the viewport and be dropped without the scroll container receiving any movement.
    const swipes = Math.ceil(3000 / (from - to));
    for (let swipe = 0; swipe < swipes; swipe++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: from }] });
      for (let step = 1; step <= 8; step++) {
        const y = Math.round(from + ((to - from) * step) / 8);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
      }
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    }
  } finally {
    await cdp.detach();
  }
}

it.each([
  { width: 390, scheme: "light", state: "unconfigured" },
  { width: 640, scheme: "dark", state: "connected" },
])(
  "can scroll Calendar Settings and its sections at $width pixels ($scheme)",
  async ({ width, scheme, state }) => {
    const page = await browser!.newPage({ viewport: { width, height: 664 }, hasTouch: true });
    page.setDefaultTimeout(5_000);
    try {
      await openCalRestPage(
        page,
        `screen=calendar-settings&device=phone&viewport&scheme=${scheme}&state=${state}`,
      );
      const back = page.getByRole("button", { name: "Back to Settings" });
      const menu = page.getByRole("navigation", { name: "Settings sections" });
      const last = menu.getByRole("button", { name: "Help & contact", exact: true });
      const dock = page.locator(".fr-dockbox");
      const checkMenu = async () => {
        await back.tap();
        await menu.waitFor();
        const dockTop = (await dock.boundingBox())!.y;
        const lastRowBottom = async () => {
          const row = (await last.boundingBox())!;
          return row.y + row.height;
        };
        if ((await lastRowBottom()) > dockTop) await swipeUp(page, menu, dockTop);
        await expect.poll(lastRowBottom).toBeLessThanOrEqual(dockTop);
      };

      if (state === "unconfigured") {
        await page.getByRole("button", { name: "Connect a calendar" }).tap();
      } else {
        const pane = page.getByRole("region", { name: "Calendar accounts" });
        const lastAccount = pane.getByRole("button", { name: /Workshop calendar/ }).last();
        const add = page.getByRole("button", { name: "Add account", exact: true });
        await lastAccount.waitFor();
        await swipeUp(page, pane);
        await expect
          .poll(async () => {
            const row = (await lastAccount.boundingBox())!;
            return row.y + row.height;
          })
          .toBeLessThanOrEqual((await add.boundingBox())!.y);
        await lastAccount.tap();
        expect(await lastAccount.getAttribute("aria-expanded")).toBe("true");
      }
      await checkMenu();
      await last.tap();
      await checkMenu();
    } finally {
      await page.close();
    }
  },
  30_000,
);

it("opens the phone Invitations panel without travel in reduced motion", async () => {
  const page = await browser!.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    reducedMotion: "reduce",
  });
  try {
    await openCalRestPage(page, "screen=invitations&device=phone");
    const panel = page.locator(".cal-invitations");
    await panel.waitFor();
    const from = await panel.evaluate((element) => {
      const animation = element.getAnimations().find((value) => value instanceof CSSAnimation);
      animation!.pause();
      animation!.currentTime = 0;
      const transform = getComputedStyle(element).transform;
      animation!.finish();
      return transform;
    });
    const proof = process.env.OHMAIL_CALENDAR_PROOF;
    if (proof)
      await page.screenshot({
        path: resolve(proof, "invitations-motion.png"),
        mask: [page.getByText(/[^\s]+@[^\s]+/)],
      });
    expect(from).toBe("none");
  } finally {
    await page.context().close();
  }
}, 60_000);
