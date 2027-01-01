/**
 * TODAY'S OHBOX SELECTION ON A PHONE, IN A REAL BROWSER. The demo's page (`demo-page/entry.tsx`: the product's
 * providers, today's views in the frame, the product's stylesheets) bundled and run in Chromium at 390 by 844 under a
 * finger. Selecting a row from its menu stands the selection's bar at the list's foot, where the dock stands at rest: by the frame's rule
 * no dock is drawn while it stands, so each control of the bar is the control under its middle and a touch on it does
 * the bar's own act, never a place's. The dock is back once the selection is cleared, and once the place is left.
 */
import { createRequire } from "node:module";
import type { Locator } from "@playwright/test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium, webkit } = require_("@playwright/test") as typeof import("@playwright/test");
type Browser = Awaited<ReturnType<typeof chromium.launch>>;
type Page = Awaited<ReturnType<Browser["newPage"]>>;
const ROOT = process.cwd();
const ORIGIN = "https://app.ohmail.test";
const PHONE = { width: 390, height: 844 } as const;
/** The row held, and the bar's four controls at a phone's width (the rest of its verbs fold behind More). */
const ROW = /Your talk is in/;
const CONTROLS = [/^1 selected/, /^Read/, /^Unread/, /^More$/] as const;

let browser: Browser | null = null;
const page$ = { js: "", css: "" };
const dirs: string[] = [];
beforeAll(async () => {
  const { build } = await import("esbuild");
  const out = mkdtempSync(join(tmpdir(), "ohmail-todays-selection-"));
  dirs.push(out);
  await build({
    entryPoints: [join(ROOT, "apps/webapp/test/frame/demo-page/entry.tsx")],
    bundle: true, format: "iife", platform: "browser", target: ["es2020"], jsx: "automatic", outdir: out,
    entryNames: "page",
    alias: { "next-intl": join(ROOT, "apps/webapp/test/editor-feel/intl-shim.mjs") },
    loader: { ".json": "json", ".css": "css", ".woff2": "dataurl", ".woff": "dataurl", ".svg": "dataurl", ".png": "dataurl", ".webp": "dataurl" },
    banner: { js: "window.process = window.process || { env: {} };" },
    define: { "process.env.NODE_ENV": '"production"', "process.env.NEXT_PUBLIC_API_BASE": "undefined" },
    logLevel: "warning",
  });
  page$.js = readFileSync(join(out, "page.js"), "utf8");
  page$.css = readFileSync(join(out, "page.css"), "utf8");
  browser = await chromium.launch();
}, 180_000);
afterAll(async () => {
  await browser?.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

/** The demo at an address, on a phone under a finger. The page's body is the product layout's. */
async function openDemo(at: string, phone = true, look?: { face: string; colorScheme: "light" | "dark" }, touch = phone, instance = browser!, width = 1440): Promise<Page> {
  const context = await instance.newContext({
    viewport: phone ? PHONE : { width, height: 900 },
    hasTouch: touch,
    isMobile: phone,
    colorScheme: look?.colorScheme,
  });
  if (look) {
    await context.addInitScript(({ face, colorScheme }) => {
      localStorage.setItem("ohmail.face", face);
      localStorage.setItem("ohmail.theme", colorScheme);
    }, look);
  }
  const page = await context.newPage();
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/page.js") return route.fulfill({ contentType: "application/javascript", body: page$.js });
    if (path === "/page.css") return route.fulfill({ contentType: "text/css", body: page$.css });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
        <link rel="stylesheet" href="/page.css"></head><body class="mo-canvas app-body today">
        <div id="app" style="display:contents"></div><script src="/page.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/demo${at}`);
  return page;
}

async function demo(...args: Parameters<typeof openDemo>): Promise<Page> {
  const page = await openDemo(...args);
  await page.getByRole("navigation", { name: "Places" }).waitFor();
  return page;
}

/** A finger held on the row picks it, once: no menu opens, and the release does not let it go again. */
async function hold(page: Page): Promise<void> {
  /* On the row's subject line, as a thumb holds a letter. */
  const subject = page.getByRole("button", { name: ROW }).locator("xpath=parent::*[@data-listing]").getByText(ROW);
  await subject.waitFor();
  const at = (await subject.boundingBox())!;
  const touch = await page.context().newCDPSession(page);
  await touch.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: at.x + 20, y: at.y + at.height / 2 }],
  });
  await page.waitForTimeout(900);
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(() => picked(page), { timeout: 5000 }).toBe(1);
  await page.waitForTimeout(400);
  expect(await picked(page)).toBe(1);
  expect(await page.getByRole("menu").count()).toBe(0);
}

/** How many rows the selection holds, as its bar says it: none while no bar stands. */
const picked = async (page: Page): Promise<number> => {
  const count = page.getByRole("button", { name: /^\d+ selected/ });
  if ((await count.count()) === 0 || !(await count.first().isVisible())) return 0;
  return Number(/^(\d+)/.exec((await count.first().getAttribute("aria-label")) ?? "")?.[1] ?? 0);
};
/** The docks drawn: the frame's navigation "Places" with a box. */
const docks = (page: Page) =>
  page.evaluate(
    () =>
      [...document.querySelectorAll('nav[aria-label="Places"]')].filter((n) => n.getBoundingClientRect().height > 0)
        .length,
  );

/** Each visible control of that name, and whether it is the control under its own middle. */
async function underItsMiddle(page: Page, name: RegExp) {
  const found = page.getByRole("button", { name });
  const seen: { box: { x: number; y: number }; hit: boolean }[] = [];
  for (const control of await found.all()) {
    if (!(await control.isVisible())) continue;
    const box = (await control.boundingBox())!;
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const hit = await control.evaluate(
      (el, at) => el.contains(document.elementFromPoint(at.x, at.y)),
      middle,
    );
    seen.push({ box: middle, hit });
  }
  return seen;
}

describe("today's Ohbox selection bar on a phone, 390 by 844, under a finger", () => {
  it("leaves the first group inside the sheet and the final History action clear of the dock", async () => {
    const page = await demo("#/ohbox");
    try {
      const scroller = page.locator(".ob-scroll");
      const first = scroller.getByRole("heading").first();
      const heading = page.locator(".oh-listhead");
      const firstBox = (await first.boundingBox())!;
      const headBox = (await heading.boundingBox())!;
      expect.soft(firstBox.y - headBox.y - headBox.height).toBe(4);
      await scroller.evaluate((list) => { list.scrollTop = list.scrollHeight; });
      const action = scroller.getByRole("button", { name: "History", exact: true });
      const actionBox = (await action.boundingBox())!;
      const dockBox = (await page.locator(".oh-dock").boundingBox())!;
      expect.soft(actionBox.y + actionBox.height).toBeLessThan(dockBox.y);
      expect(await action.evaluate((button) => {
        const box = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      })).toBe(true);
    } finally {
      await page.context().close();
    }
  });

  it("while the bar stands no dock is drawn, and each of its controls is the control under its middle", async () => {
    const page = await demo("#/ohbox");
    expect(await docks(page), "no dock at rest").toBe(1);
    await hold(page);
    const seen = await Promise.all(CONTROLS.map(async (name) => ({ name: String(name), at: await underItsMiddle(page, name) })));
    const drawn = await docks(page);
    await page.context().close();
    for (const control of seen) {
      expect(control.at.length, `${control.name} is not on screen`).toBeGreaterThan(0);
      expect(control.at.filter((c) => !c.hit), `${control.name}: something stands over it`).toEqual([]);
    }
    expect(drawn, "a dock is drawn over the selection's bar").toBe(0);
  }, 60_000);

  it("a touch on each control does the bar's own act and leaves the Ohbox where it is", async () => {
    const acts: Record<string, { hash: string; picked: number; unread: string | null; menu: number; docks: number }> = {};
    for (const name of CONTROLS) {
      const page = await demo("#/ohbox");
      /* The held row's own mark of unseen mail: said the same by today's list and by the Ohbox's own. */
      const unread = () => page.getByRole("button", { name: ROW }).locator("xpath=parent::*[@data-listing]").first().getAttribute("data-unseen");
      const before = await unread();
      await hold(page);
      const control = (await underItsMiddle(page, name))[0]!;
      await page.touchscreen.tap(control.box.x, control.box.y);
      await page.waitForTimeout(500);
      acts[String(name)] = {
        hash: await page.evaluate(() => location.hash),
        picked: await picked(page),
        unread: (await unread()) === before ? "unchanged" : "changed",
        menu: await page.getByRole("menu").count(),
        docks: await docks(page),
      };
      await page.context().close();
    }
    /* Clear ends the selection, and the dock is back. */
    expect(acts[String(CONTROLS[0])]).toEqual({ hash: "#/ohbox", picked: 0, unread: "unchanged", menu: 0, docks: 1 });
    /* Read and Unread mark the row and end the selection: the row's own mark moves, the dock is back. */
    expect(acts[String(CONTROLS[1])]).toEqual({ hash: "#/ohbox", picked: 0, unread: "changed", menu: 0, docks: 1 });
    expect(acts[String(CONTROLS[2])]).toMatchObject({ hash: "#/ohbox", picked: 0, menu: 0, docks: 1 });
    /* More opens the bar's menu over the selection, which stands: still no dock. */
    expect(acts[String(CONTROLS[3])]).toEqual({ hash: "#/ohbox", picked: 1, unread: "unchanged", menu: 1, docks: 0 });
  }, 120_000);

  it("the dock is back once the place is left while the bar stands", async () => {
    const page = await demo("#/reads");
    await page.evaluate(() => {
      location.hash = "#/ohbox";
    });
    await hold(page);
    const during = await docks(page);
    /* Back closes the newest thing on top first: the selection's bar, and only then the place. */
    await page.goBack();
    await expect.poll(() => picked(page), { timeout: 5000 }).toBe(0);
    const cleared = await docks(page);
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/reads");
    const after = await docks(page);
    await page.context().close();
    expect(during, "a dock is drawn over the selection's bar").toBe(0);
    expect(cleared, "the dock stands again once Back closed the selection's bar").toBe(1);
    expect(after, "the dock stands once the Ohbox is left").toBe(1);
  }, 60_000);
});

it.each([["desktop", false], ["phone", true]] as const)(
  "the %s's native circle button activates with Enter and updates the already-mounted live region",
  async (_device, phone) => {
    const page = await demo("#/ohbox", phone);
    try {
      const circle = page.getByRole("button", { name: "Select the message" }).first();
      const region = await page.locator('[aria-live="polite"][aria-atomic="true"]').elementHandle();
      expect(await region?.textContent()).toBe("");
      const isSeparate = await circle.evaluate(
        (button) => button.parentElement?.closest('.oh-row[data-listing], [role="button"], button') === null,
      );
      expect(isSeparate).toBe(true);
      await circle.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => picked(page)).toBe(1);
      expect(await region?.textContent()).toBe("1 selected");
      expect(await page.evaluate(() => location.hash)).toBe("#/ohbox");

      await page.keyboard.press("Space");
      await expect.poll(() => picked(page)).toBe(0);
      // The clearing is said too.
      expect(await region?.textContent()).toBe("0 selected");

      if (phone) await circle.tap();
      else await circle.click();
      await expect.poll(() => picked(page)).toBe(1);
      await page.keyboard.press("Escape");
      await expect.poll(() => picked(page)).toBe(0);
    } finally {
      await page.context().close();
    }
  },
);

it.each([["desktop", false], ["phone", true]] as const)(
  "unselected Ohbox circles keep their contact colours on %s",
  async (_device, phone) => {
    const page = await demo("#/ohbox", phone);
    try {
      const first = page.getByRole("button", { name: ROW }).locator("xpath=parent::*[@data-listing]");
      const other = page.getByRole("button", { name: /Re: Glaze order/ }).locator("xpath=parent::*[@data-listing]");
      const circleFor = async (row: ReturnType<Page["getByRole"]>) => {
        const [group, number] = await row.evaluate((el) => [
          el.closest('[role="list"]')?.getAttribute("aria-label"),
          el.closest('[role="listitem"]')?.getAttribute("aria-posinset"),
        ]);
        return row.locator("..").getByRole("button", {
          name: "Select the message · " + group + " " + number,
          exact: true,
        });
      };
      const avatar = other.getByText("G", { exact: true });
      const draw = () => avatar.evaluate((el) => {
        const { backgroundColor, color, boxShadow, visibility } = getComputedStyle(el);
        return { backgroundColor, color, boxShadow, visibility };
      }, undefined, { timeout: 2000 });
      const before = await draw();
      expect(before.visibility).toBe("visible");
      const names = await page.locator(".oh-selection-circle").evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute("aria-label")),
      );
      expect(names.length, "the Ohbox's circles are mounted").toBeGreaterThan(0);
      expect(new Set(names).size, "no two circles share a name").toBe(names.length);
      for (const name of names) expect(name).toMatch(/ · .+ [1-9][0-9]*$/);
      await (await circleFor(first)).press("Enter");
      await expect.poll(() => picked(page)).toBe(1);
      expect(await first.getByText("P", { exact: true }).count()).toBe(0);
      expect(await draw()).toEqual(before);

      const otherCircle = await circleFor(other);
      if (!phone) {
        await otherCircle.hover();
        await expect.poll(async () => (await draw()).boxShadow).not.toBe(before.boxShadow);
        await page.mouse.move(0, 0);
        await expect.poll(async () => (await draw()).boxShadow).toBe(before.boxShadow);
      }
      await otherCircle.focus();
      await expect.poll(async () => (await draw()).boxShadow).not.toBe(before.boxShadow);
      expect((await draw()).backgroundColor).toBe(before.backgroundColor);
      await page.keyboard.press("Space");
      await expect.poll(() => picked(page)).toBe(2);
      expect(await otherCircle.getAttribute("aria-pressed")).toBe("true");
    } finally {
      await page.context().close();
    }
  },
);

const looks = (["paper", "mono"] as const).flatMap((face) =>
  (["light", "dark"] as const).flatMap((colorScheme) =>
    [false, true].map((phone) => ({ face, colorScheme, phone })),
  ),
);

it.each(looks)("shows the keyboard's indicator in $face $colorScheme (phone: $phone)", async (look) => {
  const page = await demo("#/ohbox", look.phone, look);
  try {
    const rows = page.locator(".oh-row[data-listing]");
    const start = rows.filter({ hasText: /Your talk is in/ });
    await start.locator(".oh-row-open").focus();
    const focused = rows.filter({ has: page.locator(".oh-row-open:focus-visible") });
    const paint = () => focused.evaluate((option) => {
      const css = getComputedStyle(option);
      const sample = document.createElement("canvas").getContext("2d")!;
      const sheet = css.getPropertyValue("--sheet");
      const luminance = (colour: string) => {
        sample.fillStyle = sheet;
        sample.fillRect(0, 0, 1, 1);
        sample.fillStyle = colour;
        sample.fillRect(0, 0, 1, 1);
        const [r, g, b] = sample.getImageData(0, 0, 1, 1).data;
        const linear = (c: number) => c / 255 <= 0.04045 ? c / 3294.6 : ((c / 255 + 0.055) / 1.055) ** 2.4;
        return 0.2126 * linear(r!) + 0.7152 * linear(g!) + 0.0722 * linear(b!);
      };
      const contrast = (colour: string | undefined, against: string) => {
        if (!colour) return 0;
        const [light, dark] = [luminance(colour), luminance(against)].sort((a, b) => b - a);
        return (light! + 0.05) / (dark! + 0.05);
      };
      const probe = document.createElement("span");
      probe.style.backgroundColor = css.getPropertyValue("--row-open");
      option.append(probe);
      const openFill = getComputedStyle(probe).backgroundColor;
      probe.remove();
      const open = option.hasAttribute("data-open");
      const ring = css.boxShadow.match(/(?:rgba?|color)\([^)]+\)/)?.[0];
      const bounds = option.getBoundingClientRect();
      const scroll = option.closest(".ob-scroll")!;
      const edge = bounds.right - 0.5;
      return {
        outline: css.outlineStyle,
        shadow: css.boxShadow,
        ringContrast: contrast(ring, sheet),
        sheetContrast: contrast(css.backgroundColor, sheet),
        fillContrast: contrast(ring, css.backgroundColor),
        textContrast: contrast(css.color, css.backgroundColor),
        transition: css.transitionProperty,
        open,
        background: css.backgroundColor,
        openFill,
        scrolled: scroll.scrollTop > 0,
        rightVisible: edge < scroll.getBoundingClientRect().left + scroll.clientWidth &&
          option.contains(document.elementFromPoint(edge, bounds.top + bounds.height / 2)),
      };
    });
    const expectInsetRing = (shadow: string) => {
      expect(shadow.replace(/(?:rgba?|color)\([^)]+\)/, "").trim()).toBe("0px 0px 0px 1px inset");
    };
    const checkQuiet = async () => {
      const quiet = await paint();
      expect(quiet).toMatchObject({ open: false, outline: "none", rightVisible: true });
      expectInsetRing(quiet.shadow);
      expect(quiet.fillContrast).toBeGreaterThanOrEqual(3);
      expect(quiet.ringContrast).toBeGreaterThanOrEqual(3);
    };
    await checkQuiet();

    for (let step = 1; step <= 20; step++) {
      const old = await focused.locator(".oh-row-open").elementHandle();
      await page.keyboard.press("ArrowDown");
      await expect.poll(() => old!.evaluate((row) => row === document.activeElement)).toBe(false);
      expect(await focused.count()).toBe(1);
      const current = await paint();
      expect(current).toMatchObject({ outline: "none", open: true, rightVisible: true });
      expect(current.background).toBe(current.openFill);
      if (look.face === "paper") {
        expect(current.shadow).toBe("none");
        expect(current.sheetContrast).toBeGreaterThanOrEqual(3);
      } else {
        expectInsetRing(current.shadow);
        expect(current.ringContrast).toBeGreaterThanOrEqual(3);
        expect(current.fillContrast).toBeGreaterThanOrEqual(3);
      }
      expect(current.textContrast).toBeGreaterThanOrEqual(4.5);
      if (step >= 3 && current.scrolled) break;
    }
    expect((await paint()).scrolled).toBe(true);

    await page.emulateMedia({ reducedMotion: "reduce" });
    const previous = await focused.locator(".oh-row-open").elementHandle();
    await page.keyboard.press("ArrowUp");
    await expect.poll(() => previous!.evaluate((row) => row === document.activeElement)).toBe(false);
    expect((await paint()).transition).toBe("none");
    // A non-navigation key commits the staged arrow step before we focus a closed row.
    await page.keyboard.press("Shift");

    const scroller = page.locator(".ob-scroll");
    await scroller.evaluate((list) => {
      const view = list.getBoundingClientRect();
      const closed = [...list.querySelectorAll<HTMLElement>('.oh-row[data-listing]:not([data-open])')].find((row) => {
        const box = row.getBoundingClientRect();
        return box.top >= view.top && box.bottom <= view.bottom;
      });
      closed?.querySelector<HTMLElement>(".oh-row-open")!.focus({ preventScroll: true });
    });
    expect((await paint()).scrolled).toBe(true);
    await checkQuiet();
  } finally {
    await page.context().close();
  }
}, 30_000);

describe("phone notification choices and letter reading", () => {
  it("fits the words of demo notification labels next to their switches", async () => {
    const page = await openDemo("#/settings/notifications", true, { face: "paper", colorScheme: "dark" });
    try {
      const group = page.getByRole("group", { name: "People in Ohbox" });
      const label = group.getByText("People in Ohbox", { exact: true });
      const toggle = group.getByRole("switch", { name: "People in Ohbox" });
      await label.waitFor();
      const { lines, splitWords } = await label.evaluate(async (node) => {
        await document.fonts.ready;
        const range = document.createRange();
        range.selectNodeContents(node);
        const lines = range.getClientRects().length;
        const splitWords: string[] = [];
        const text = node.firstChild;
        if (!(text instanceof Text) || text !== node.lastChild) {
          throw new Error("The notification label should contain a single text node");
        }
        for (const word of text.data.matchAll(/\S+/g)) {
          range.setStart(text, word.index);
          range.setEnd(text, word.index + word[0].length);
          const rows = new Set(Array.from(range.getClientRects(), (rect) => rect.top));
          if (rows.size > 1) splitWords.push(word[0]);
        }
        return { lines, splitWords };
      });
      expect(lines).toBeLessThanOrEqual(3);
      expect(splitWords).toEqual([]);
      const before = await toggle.getAttribute("aria-checked");
      await toggle.tap();
      expect(await toggle.getAttribute("aria-checked")).not.toBe(before);
      // A phone Settings section takes the dock's place until Back returns to the list.
      const places = page.getByRole("navigation", { name: "Places" });
      expect(await places.count()).toBe(0);
      await page.getByRole("button", { name: "Back to Settings" }).tap();
      await places.waitFor();
    } finally {
      await page.context().close();
    }
  });

  it.each([true, false])("shows every held letter's body before filing (phone: %s)", async (phone) => {
    const page = await demo("#/screener", phone);
    try {
      if (phone) {
        await page.getByRole("button", { name: /Lena Kaufmann/ }).locator("xpath=parent::*[@data-listing]").getByText("Kleine Ergänzung").tap();
      } else {
        // The subject line offers the destinations under a pointer. Open the letter from its sender line.
        await page.getByRole("button", { name: /Lena Kaufmann/ }).locator("xpath=parent::*[@data-listing]").click({ position: { x: 80, y: 5 } });
      }
      const letters = page.getByRole("feed", { name: "Lena Kaufmann" });
      await letters.getByRole("heading", { name: "Kleine Ergänzung" }).waitFor();
      await expect.poll(async () => ({
        first: await letters.getByText(/Zeit für einen Besuch in der Werkstatt/).isVisible(),
        latest: await letters.getByText(/Falls es nächste Woche nicht klappt/).isVisible(),
      }), { timeout: 3500 }).toEqual({ first: true, latest: true });
    } finally {
      await page.context().close();
    }
  });

  it("returns to the Screener list with browser Back and reopens the reader with Forward", async () => {
    const page = await demo("#/reads");
    try {
      const nav = page.getByRole("navigation", { name: "Places" });
      await nav.getByRole("button", { name: /^Screener/ }).tap();
      const list = page.getByRole("list", { name: "Screener" });
      await list.getByRole("button", { name: /Paperbird/ }).locator("xpath=parent::*[@data-listing]").getByText(/Welcome to Paperbird/).tap();
      const sender = page.getByRole("feed", { name: "Paperbird" });
      await sender.waitFor();
      await page.goBack();
      await expect.poll(() => list.isVisible(), { timeout: 3500 }).toBe(true);
      expect(await sender.isVisible()).toBe(false);
      await page.goForward();
      await sender.waitFor({ timeout: 3500 });
      await page.getByRole("button", { name: "Screener", exact: true }).filter({ visible: true }).tap();
      await list.waitFor();
      await page.goBack();
      await page.getByRole("heading", { name: "News", exact: true }).waitFor();
    } finally {
      await page.context().close();
    }
  });

  it.each([true, false])("fits the sender name and a single address line in a phone reader (touch: %s)", async (touch) => {
    const page = await demo("#/ohbox", true, { face: "paper", colorScheme: "light" }, touch);
    try {
      // Press where the subject is drawn. On a touch layout the row's open control takes the press.
      const drawn = (await page.getByRole("button", { name: /Giulia Ferrari.*Glaze order/ }).locator("xpath=parent::*[@data-listing]").getByText(/Glaze order/).boundingBox())!;
      await page.mouse.click(drawn.x + Math.min(8, drawn.width / 2), drawn.y + drawn.height / 2);
      const name = page.getByRole("button", { name: /^Giulia Ferrari / }).getByText("Giulia Ferrari", { exact: true });
      await name.waitFor();
      const geometry = await name.evaluate((element) => {
        const name = element as HTMLElement;
        const address = name.nextElementSibling as HTMLElement;
        return {
          nameFits: name.scrollWidth <= name.clientWidth + 1,
          addressBelow: address.getBoundingClientRect().top >= name.getBoundingClientRect().bottom - 1,
          addressLines: address.offsetHeight / parseFloat(getComputedStyle(address).lineHeight),
        };
      });
      expect(geometry).toMatchObject({ nameFits: true, addressBelow: true });
      expect(geometry.addressLines).toBeLessThan(1.25);
    } finally {
      await page.context().close();
    }
  });
});

it.each(["Later", "Parked"])("closes More on browser Back from %s", async (place) => {
  const page = await demo("#/ohbox");
  try {
    const more = page.getByRole("navigation", { name: "Places" }).getByRole("button", { name: /^More/ });
    const drawer = page.locator(".fr-railsheet");
    await more.tap();
    await drawer.getByRole("button", { name: new RegExp(`^${place}`) }).tap();
    const visited = page.url();
    expect(visited).not.toMatch(/#\/ohbox/);
    await more.tap();
    await drawer.waitFor();
    /* The drawer stands on an entry of its own, asked for after the paint that opened it: wait for
       that entry, so the Back below has the layer to close and not the place under it. */
    await expect
      .poll(() => page.evaluate(() => (history.state as { ohmailLayer?: number } | null)?.ohmailLayer ?? 0), {
        timeout: 5000,
      })
      .toBeGreaterThanOrEqual(1);
    /* Back closes what lies on top before it leaves the place: the drawer first, the place once nothing
       is open. The drawer's kept entry is passed over on the way through the history, so the way back
       from here is the place itself — the Ohbox list, alive under the finger. */
    await page.goBack();
    await expect.poll(() => drawer.isVisible()).toBe(false);
    expect(page.url(), "the first Back closed the drawer, not the place").toBe(visited);
    await page.goBack();
    await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/ohbox");
    await page.getByRole("list").locator(".oh-row[data-listing]").first().tap();
  } finally {
    await page.context().close();
  }
});

for (const engine of [chromium, webkit]) {
  it.each([1280, 390])(`opens the letter from sender text and Screening from actions in ${engine.name()} at %i`, async (width) => {
    const phone = width === 390;
    const instance = engine === chromium ? browser! : await engine.launch();
    try {
      for (const action of ["circle", "right", "hold", "name", "address"] as const) {
        const page = await demo("#/ohbox", phone, undefined, true, instance, width);
        page.setDefaultTimeout(5000);
        const row = page.locator(".oh-row[data-listing]").filter({ hasText: ROW }).first();
        const name = row.locator(".oh-row-who");
        const sheet = page.getByRole("dialog", { name: /^(Screening for |Options for )/ });
        const press = (el: Locator) => phone ? el.tap() : el.click();
        await name.waitFor();
        if (action === "circle") {
          await press(row.locator("..").getByRole("button", { name: "Select the message" }));
          await expect.poll(() => picked(page)).toBe(1);
          expect(await sheet.count()).toBe(0);
          expect(await page.evaluate(() => location.hash)).toBe("#/ohbox");
        } else if (action === "right" || action === "hold") {
          if (action === "right") await name.click({ button: "right" });
          else {
            // Exercise the touch pointer sequence and the release click even on engines without CDP.
            const box = (await name.boundingBox())!;
            const touch = { pointerType: "touch", pointerId: 3, isPrimary: true,
              clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 };
            await name.dispatchEvent("pointerdown", touch);
            await page.waitForTimeout(650);
            await name.dispatchEvent("pointerup", touch);
            // A finger's own click counts one press; a click that counts none is a key's, and stays its own.
            await name.dispatchEvent("click", { detail: 1 });
            /* Under a finger the hold picks the letter; Screening stands in the letter itself. */
            await expect.poll(() => picked(page)).toBe(1);
            expect(await page.getByRole("menu").count()).toBe(0);
            expect(await page.evaluate(() => location.hash)).toBe("#/ohbox");
            await page.context().close();
            continue;
          }
          await press(page.getByRole("menuitem", { name: "Screening", exact: true }));
          await sheet.waitFor();
          expect(await page.evaluate(() => location.hash)).toBe("#/ohbox");
        } else {
          await press(action === "name" ? name : row.locator(".oh-row-address"));
          const sender = page.locator(`.oh-messagehead-sender:visible .oh-messagehead-${action}`).first();
          await sender.waitFor();
          expect(await sheet.count()).toBe(0);
          expect(await page.evaluate(() => location.hash)).toContain("#/ohbox/m/");
          await press(sender);
          await sheet.waitFor();
        }
        await page.context().close();
      }
    } finally {
      if (engine === webkit) await instance.close();
    }
  }, 60_000);
}

it.each(["reads", "receipts"])("opens a phone %s preview from the sender and offers Screening on right click", async (place) => {
  const page = await demo(`#/${place}`);
  page.setDefaultTimeout(5000);
  try {
    const card = page.locator("[data-stream-item]").first();
    const sender = card.locator(".oh-messagehead-name").first();
    await sender.waitFor();
    expect(await sender.evaluate(el => el.closest("button") === null)).toBe(true);
    await sender.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Screening" }).waitFor();
    await page.keyboard.press("Escape");
    await sender.tap();
    await page.locator("button.oh-messagehead-sender:visible").first().waitFor();
    expect(await page.evaluate(() => location.hash)).toContain(`#/${place}/m/`);
  } finally {
    await page.context().close();
  }
});

for (const engine of [chromium, webkit]) {
  it.each(["ohbox", "screener"])("opens the visible sender without filing in %s on " + engine.name(), async (place) => {
    const instance = engine === chromium ? browser! : await engine.launch();
    const page = await demo("#/" + place, false, undefined, false, instance, 1280);
    page.setDefaultTimeout(5000);
    try {
      // Ohbox can fold the first address for its personal tag. Waiting already previews its first sender.
      const slots = page.locator(".oh-row-slot:has(.oh-selection-circle)");
      const slot = place === "ohbox" ? slots.filter({ hasText: ROW }).first() : slots.nth(1);
      const row = slot.locator(".oh-row").first();
      const sender = row.locator(".oh-row-who");
      const address = row.locator(".oh-row-address-words");
      await address.waitFor();
      await page.evaluate(() => document.fonts.ready);
      // The place still comes in by a pixel or two: what is measured is the row at rest.
      await slot.evaluate(async (el) => {
        for (let same = 0, last = -1; same < 5; ) {
          await new Promise((done) => requestAnimationFrame(done));
          const { y } = el.getBoundingClientRect();
          same = y === last ? same + 1 : 0;
          last = y;
        }
      });
      const id = await row.getAttribute("data-id");
      expect(id).toBeTruthy();
      expect(await row.getAttribute("data-open")).toBeNull();
      // In both the choices stand over the end of line one, over the address: the name, at the line's start, stays
      // clear and is where to aim.
      const before = (await sender.boundingBox())!;
      expect(before.width).toBeGreaterThan(20);
      // Aim before the controls appear, then press the same spot once they are visible.
      const x = before.x + before.width / 2;
      const y = before.y + before.height / 2;
      await page.mouse.move(x, y);
      const actions = slot.locator("button.oh-row-place-option:visible, button.oh-row-place-word:visible, .oh-row-quick > button:visible");
      await actions.first().waitFor();
      const edge = (await actions.first().boundingBox())!;
      const after = (await sender.boundingBox())!;
      expect(after.x + after.width).toBeLessThanOrEqual(edge.x);
      if (place === "screener") {
        // Whom the letter is from is what is decided on: the name does not move, and what is left of the address
        // still belongs to the letter.
        for (const axis of ["x", "y", "width", "height"] as const) expect(after[axis]).toBeCloseTo(before[axis], 0);
        const rest = (await address.boundingBox())!;
        expect(rest.width).toBeGreaterThan(20);
        expect(rest.x + rest.width).toBeLessThanOrEqual(edge.x);
        expect(await address.evaluate((el) => {
          const box = el.getBoundingClientRect();
          const target = document.elementFromPoint(box.right - 2, box.top + box.height / 2);
          return target?.closest(".oh-row") === el.closest(".oh-row");
        })).toBe(true);
      }
      await page.mouse.click(x, y);
      await expect.poll(() => row.getAttribute("data-open"), { timeout: 5000 }).toBe("");
      expect(await row.getAttribute("data-id")).toBe(id);
      expect(await page.getByRole("button", { name: "Undo", exact: true }).count()).toBe(0);
      expect(await row.locator(".oh-row-open").getAttribute("aria-description")).toContain("Screening in the menu");
    } finally {
      await page.context().close();
      if (engine === webkit) await instance.close();
    }
  }, 30_000);
}

it.each(["later", "parked", "resurface", "tag"])(
  "offers Screening for the last letter after Escape in %s",
  async (place) => {
    const page = await demo("#/" + place, false, undefined, false, browser!, 1280);
    page.setDefaultTimeout(5000);
    try {
      const row = page.locator(".oh-row-slot:has(.oh-selection-circle) .oh-row").first();
      await row.locator(".oh-row-who").click();
      await page.locator("button.oh-messagehead-sender:visible").first().waitFor();
      const address = await row.locator(".oh-row-address-words").textContent();
      await page.keyboard.press("Escape");
      await page.waitForURL(url => url.hash === "#/" + place);
      await page.keyboard.press("s");
      const item = page.getByRole("menuitem", { name: /^Screening for / });
      await item.waitFor({ timeout: 2500 });
      expect(await item.textContent()).toContain(address);
      expect(await row.locator(".oh-row-open").getAttribute("aria-description")).toContain("Screening in the menu");
    } finally {
      await page.context().close();
    }
  },
);

it.each(["ohbox", "reads", "receipts"])(
  "keeps the middle of a narrow %s row open when the address stacks",
  async (place) => {
    const page = await demo("#/" + place, false, undefined, false, browser!, 1280);
    try {
      const open = page.locator("section.fr-list .oh-row[data-listing] > .oh-row-open").first();
      await open.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const id = await open.evaluate((el) => el.parentElement!.dataset.id);
      const box = (await open.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      expect(await open.evaluate((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return document.elementFromPoint(x + width / 2, y + height / 2) === el;
      })).toBe(true);
      await open.click();
      await page.waitForURL((url) => url.hash === "#/" + place + "/m/" + id);
    } finally {
      await page.context().close();
    }
  },
);
