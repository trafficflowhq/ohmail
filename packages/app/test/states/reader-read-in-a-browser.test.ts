/**
 * THE READ RULE IN A REAL BROWSER, on the reader's states page: what jsdom cannot show, a column laid out by the
 * kit's sheets and the body's own text. A conversation of three unread letters, opened on the first, which is long:
 * once its first lines stayed 0.7 s with its sender line on screen it turns read, exactly once, and the two letters
 * below the fold never do. And the wide window (B12-1): from 1440 up the column keeps its width and what is read
 * stands centred at the reading width, the panel on its middle and no wider. Nothing leaves the machine: the page is served on a
 * routed origin.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readerHeadingCases } from "./reader-heading-cases.js";
import { readerLayoutCases } from "./reader-layout-cases.js";
import { readerTurnCases } from "./reader-turn-cases.js";
import { threadPictureCases } from "./thread-pictures-cases.js";
import { threadSquaresEntryCases } from "./thread-squares-entry-cases.js";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium, webkit } = require_("@playwright/test") as typeof import("@playwright/test");

const ORIGIN = "http://reader.states.invalid";
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
let html = "";

beforeAll(async () => {
  const states = (await import("./reader-states.mjs")) as { readerStatesPage: () => Promise<string> };
  html = await states.readerStatesPage();
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

it.each([
  { width: 840, zoom: 1.5, touch: false },
  { width: 1024, zoom: 1.5, touch: false },
  { width: 842, zoom: 1.5, touch: true },
  { width: 875, zoom: 1.25, touch: false },
  { width: 975, zoom: 1.25, touch: false },
  { width: 1025, zoom: 1, touch: false },
])(
  "keeps the German reader usable at $width pixels and text scale $zoom (touch: $touch)",
  async ({ width, zoom, touch }) => {
    const page = await browser!.newPage({
      viewport: { width, height: 900 },
      hasTouch: touch,
      isMobile: touch,
      reducedMotion: "reduce",
    });
    try {
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ contentType: "text/html; charset=utf-8", body: html }),
      );
      await page.goto(`${ORIGIN}/?viewport&lang=de&open=lt-journal`);
      const reader = page.locator(".fr-reading");
      const heading = reader.locator(".oh-messagehead").first();
      await heading.waitFor();
      await page.locator("html").evaluate((el: HTMLElement, size) => {
        el.style.setProperty("zoom", String(size));
        el.style.setProperty("--ui-zoom", String(size));
      }, zoom);
      await expect
        .poll(async () => ((await reader.boundingBox())?.width ?? 0) / zoom)
        .toBeGreaterThanOrEqual(395);
      await expect
        .poll(async () => ((await heading.boundingBox())?.height ?? Infinity) / zoom)
        .toBeLessThan(220);
    } finally {
      await page.close();
    }
  },
);

type Read = { kind: string; messageIds?: string[]; unread?: boolean };

it.each(["light", "dark"])(
  "keeps the phone reader scrollport above the Reply and Forward bar in %s",
  async (scheme) => {
    const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
    try {
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
      );
      await page.goto(
        `${ORIGIN}/?open=rd-a&read=1&screen=reading&device=phone&face=paper&invitation&scheme=${scheme}`,
      );
      const show = page.getByRole("button", { name: "Show in calendar" }).last();
      await show.waitFor({ timeout: 5000 });
      const port = page.locator("[data-reading-scroll]");
      await expect
        .poll(async () => {
          const scroll = (await port.boundingBox())!;
          const foot = (await page.locator('.oh-sheet[data-kind="reading"] > .oh-sheet-foot').boundingBox())!;
          return scroll.y + scroll.height - foot.y;
        })
        .toBeLessThanOrEqual(1);
      await port.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      await show.tap({ trial: true, timeout: 3000 });
    } finally {
      await page.close();
    }
  },
  30_000,
);

describe("opening a conversation in a real browser", () => {
  it.each([
    { width: 1440, height: 900, device: "desktop", face: "paper" },
    { width: 1440, height: 900, device: "desktop", face: "mono" },
    { width: 390, height: 844, device: "phone", face: "paper" },
    { width: 390, height: 844, device: "phone", face: "mono" },
  ])(
    "opens an older link on the latest letter at $width in $face",
    async ({ width, height, device, face }) => {
      const page = await browser!.newPage({ viewport: { width, height } });
      try {
        await page.route(`${ORIGIN}/**`, (route) =>
          route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
        );
        await page.goto(`${ORIGIN}/?open=rd-a&read=1&screen=reading&device=${device}&face=${face}`);
        const letters = page.locator("[data-reading-scroll] [data-conv-id]");
        await letters.last().waitFor({ timeout: 5000 });
        expect(
          await letters.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-conv-id"))),
        ).toEqual(["rd-a", "rd-b", "rd-c"]);
        const latestSquare = page.getByRole("button", { name: /^Message 3 of 3/ });
        expect.soft(await latestSquare.getAttribute("aria-current")).toBe("true");
        expect(await letters.last().getAttribute("aria-current")).toBe("true");
        const layout = await letters.last().evaluate((letter) => {
          const port = letter.closest("[data-reading-scroll]")!;
          const view = port.getBoundingClientRect();
          const head = port.querySelector(".oh-readinghead");
          const top =
            head && getComputedStyle(head).position === "sticky"
              ? Math.max(view.top, head.getBoundingClientRect().bottom)
              : view.top;
          const box = letter.getBoundingClientRect();
          return { scroll: port.scrollTop, visible: box.top >= top - 1 && box.top < view.bottom };
        });
        expect(layout.scroll).toBeGreaterThan(1000);
        expect(layout.visible).toBe(true);
      } finally {
        await page.close();
      }
    },
    30_000,
  );
});

it("changes the opening and the squares when Conversation order is switched in Settings", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    const thread = `${ORIGIN}/?open=rd-a&read=1&screen=reading`;
    const letters = page.locator("[data-reading-scroll] [data-conv-id]");
    const ids = () => letters.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-conv-id")));
    await page.goto(thread);
    await expect.poll(ids).toEqual(["rd-a", "rd-b", "rd-c"]);
    expect(await letters.last().getAttribute("aria-current")).toBe("true");
    await page.goto(`${ORIGIN}/?preferences=1`);
    await page.getByRole("button", { name: "One heading" }).waitFor();
    const bottom = page.getByRole("radio", { name: "Latest at the bottom" });
    await bottom.waitFor({ timeout: 3000 });
    expect(await bottom.getAttribute("aria-checked")).toBe("true");
    await page.getByRole("radio", { name: "Latest at the top" }).click();

    await page.goto(thread);
    await expect.poll(ids).toEqual(["rd-c", "rd-b", "rd-a"]);
    expect(await letters.first().getAttribute("aria-current")).toBe("true");
    const first = page.getByRole("button", { name: /^Message 1 of 3 from Flurina/ });
    expect(await first.getAttribute("aria-current")).toBe("true");
    const port = page.locator("[data-reading-scroll]");
    expect(await port.evaluate((el) => el.scrollTop)).toBe(0);
    await first.press("ArrowDown");
    const second = page.getByRole("button", { name: /^Message 2 of 3 from Nadja/ });
    expect(await second.evaluate((el) => el === document.activeElement)).toBe(true);
    await second.press("Enter");
    expect(await second.getAttribute("aria-current")).toBe("true");
    expect(await port.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.goto(`${ORIGIN}/?preferences=1&otherAccount=1`);
    expect(await bottom.getAttribute("aria-checked")).toBe("true");
  } finally {
    await page.close();
  }
}, 30_000);

describe("the read rule in a real browser", () => {
  it("a letter chosen by square turns read once, after the dwell; the letters below the fold never do", async () => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(`${ORIGIN}/?open=rd-a&read=1&screen=reading`);
    await page.waitForSelector('[data-conv-id="rd-a"][data-body-ready]', { timeout: 15_000 });
    await page.getByRole("button", { name: /^Message 1 of 3/ }).click();
    const reads = (): Promise<Read[]> =>
      page.evaluate(() =>
        ((globalThis as { readerMutations?: Read[] }).readerMutations ?? []).filter(
          (m) => m.kind === "mark_seen",
        ),
      );
    // Before the dwell, nothing.
    expect(await reads()).toEqual([]);
    await page.waitForTimeout(2_000);
    const after = await reads();
    expect(after.map((m) => [m.messageIds, m.unread])).toEqual([[["rd-a"], false]]);
    // The letters below the fold stayed off screen, and unread.
    const below = await page.evaluate(() => {
      const sc = document.querySelector(".oh-sheet-scroll")!.getBoundingClientRect();
      return ["rd-b", "rd-c"].map(
        (id) => document.querySelector(`[data-conv-id="${id}"]`)!.getBoundingClientRect().top > sc.bottom,
      );
    });
    expect(below).toEqual([true, true]);
    await page.waitForTimeout(1_000);
    expect((await reads()).length).toBe(1);
    expect(errors).toEqual([]);
    await page.close();
  }, 60_000);

  it("marks the visible middle and newest messages when the newest message is chosen", async () => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    try {
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
      );
      await page.goto(`${ORIGIN}/?open=rd-c&read=1&screen=reading`);
      await page.waitForSelector('[data-conv-id="rd-c"][data-body-ready]');
      const marked = () =>
        page.evaluate(() =>
          ((globalThis as { readerMutations?: Read[] }).readerMutations ?? [])
            .filter((m) => m.kind === "mark_seen" && m.unread === false)
            .flatMap((m) => m.messageIds ?? [])
            .sort(),
        );
      await expect.poll(marked, { timeout: 4000 }).toEqual(["rd-b", "rd-c"]);
      await page.waitForTimeout(850);
      expect(await marked()).toEqual(["rd-b", "rd-c"]);
    } finally {
      await page.close();
    }
  }, 20_000);
});

describe("the wide window in a real browser", () => {
  /** The reading body's box, the panel's, and the column's, at one window size. */
  async function measure(width: number, height: number) {
    const page = await browser!.newPage({ viewport: { width, height } });
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(`${ORIGIN}/?open=lt-log&screen=reading`);
    await page.waitForSelector('[data-conv-id="lt-log"][data-body-ready]', { timeout: 15_000 });
    const boxes = await page.evaluate(() => {
      const box = (el: Element | null) => {
        const r = el!.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width };
      };
      return {
        column: box(document.querySelector('.oh-sheet[data-kind="reading"]')),
        run: box(document.querySelector('.oh-sheet[data-kind="reading"] .oh-sheet-body')),
        panel: box(document.querySelector('[role="toolbar"]')),
        readw: parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--readw")),
      };
    });
    await page.close();
    return boxes;
  }

  it("at 2536 the run is the reading width and centred, the panel on its middle and no wider; at 1440 the run fills the column", async () => {
    const wide = await measure(2536, 1303);
    expect(wide.readw).toBe(740);
    expect(wide.run.width).toBeLessThanOrEqual(wide.readw + 8);
    expect(wide.run.width).toBeGreaterThan(wide.readw - 8);
    const sideL = wide.run.left - wide.column.left;
    const sideR = wide.column.right - wide.run.right;
    expect(Math.abs(sideL - sideR)).toBeLessThanOrEqual(1);
    // The panel stands on the run's middle, not the wide column's.
    const mid = (b: { left: number; right: number }) => (b.left + b.right) / 2;
    expect(Math.abs(mid(wide.panel) - mid(wide.run))).toBeLessThanOrEqual(1);
    expect(wide.panel.width).toBeLessThanOrEqual(wide.run.width + 1);
    const desk = await measure(1440, 900);
    expect(desk.run.width).toBeGreaterThan(desk.column.width - 16);
  }, 60_000);
});

describe("the panel's folds in a real browser", () => {
  /* Every verb of a letter that went to two more people, in the design's order (the panel's and More's). */
  const VERBS = ["Reply", "Reply all", "Forward", "Later", "Park", "Resurface", "Tag", "Mark unread"];
  /* What folds first: the highest rank. Reply, Forward and the read slot never fold. */
  const FOLDS = ["Tag", "Resurface", "Park", "Later", "Reply all"];
  /*
   * The design's panel at each size: what stands in it, in order, each with its word or its icon alone, and what
   * stands behind More. On the upright foldable the read slot gives up its word first, and Reply all and Tag stand
   * behind More; on a phone the read slot does too. At 1280 what folds is read by the rule.
   */
  const SIZES: readonly (readonly [string, number, number, string[] | null, string[] | null])[] = [
    ["", 1280, 800, null, null],
    [
      "device=fold&",
      719,
      841,
      ["Reply: word", "Forward: word", "Mark unread: icon"],
      ["Reply all", "Later", "Park", "Resurface", "Tag", "Delete"],
    ],
    [
      "device=phone&",
      390,
      844,
      ["Reply: word", "Forward: word", "Later: word"],
      ["Reply all", "Park", "Resurface", "Tag", "Mark unread", "Delete"],
    ],
  ];
  for (const [device, width, height, panelIs, moreIs] of SIZES)
    it(`${device}${width} wide: the panel's verbs stand in the design's order, in the panel or behind More, and a folded one runs from there`, async () => {
      const page = await browser!.newPage({ viewport: { width, height } });
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
      );
      await page.goto(`${ORIGIN}/?all=1&${device}open=lt-log&screen=reading`);
      await page.waitForSelector('[data-conv-id="lt-log"][data-body-ready]', { timeout: 15_000 });
      const panel = page.getByRole("toolbar", { name: "Actions" });
      /* The panel's verbs as they stand, in order: each with its word, or its icon alone. */
      const standing = await panel.evaluate((bar) =>
        [...bar.querySelectorAll<HTMLButtonElement>("button")]
          .filter((b) => b.getBoundingClientRect().width > 0 && b.getAttribute("aria-label") !== "More")
          .map((b) => `${b.getAttribute("aria-label")}: ${b.innerText.trim() === "" ? "icon" : "word"}`),
      );
      const shown = standing.map((s) => s.slice(0, s.indexOf(":")));
      console.log(`PANEL ${width}: ${standing.join(", ")}`);
      /* On a phone the frame's dock stands over the panel while a letter is open (the frame's to rule): pressed as an event. */
      if (width < 600) await panel.getByRole("button", { name: "More" }).dispatchEvent("click");
      else await panel.getByRole("button", { name: "More" }).click();
      const menuItems = await page.getByRole("menuitem").all();
      const behind = await Promise.all(
        menuItems.map(async (item) => /^- menuitem "([^"]+)"/.exec(await item.ariaSnapshot())?.[1]),
      );
      console.log(`MORE ${width}: ${behind.join(", ")}`);
      expect(VERBS.filter((v) => !shown.includes(v) && !behind.includes(v))).toEqual([]);
      expect(VERBS.filter((v) => shown.includes(v) && behind.includes(v))).toEqual([]);
      expect(shown, "the panel stands in the design's order").toEqual(VERBS.filter((v) => shown.includes(v)));
      expect(behind, "More lists in the panel's order, Delete last").toEqual([
        ...VERBS.filter((v) => behind.includes(v)),
        "Delete",
      ]);
      if (panelIs) expect(standing).toEqual(panelIs);
      if (moreIs) expect(behind).toEqual(moreIs);
      else {
        /* What folded is the highest ranks first, and Reply, Forward and the read slot stand with their words. */
        const folded = FOLDS.filter((v) => behind.includes(v));
        expect(folded).toEqual(FOLDS.slice(0, folded.length));
        expect(standing.filter((s) => /^(Reply|Forward|Mark unread):/.test(s))).toEqual([
          "Reply: word",
          "Forward: word",
          "Mark unread: word",
        ]);
      }
      const folded = VERBS.filter((v) => behind.includes(v));
      if (width < 1440) expect(folded.length).toBeGreaterThan(0);
      if (folded.includes("Park")) {
        await page.getByRole("menuitem", { name: "Park" }).dispatchEvent("click");
        const pressed = await page.evaluate(() =>
          (
            (globalThis as { readerMutations?: { kind: string; state?: string }[] }).readerMutations ?? []
          ).filter((m) => m.kind === "triage_set"),
        );
        expect(pressed).toEqual([expect.objectContaining({ state: "set_aside" })]);
      }
      await page.close();
    }, 60_000);
});

describe("the letter's body brings no sheet of the old kit's ground", () => {
  it("in the paper face no key hint stands on a control unless it is shown on purpose", async () => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(`${ORIGIN}/?open=lt-log&screen=reading`);
    await page.waitForSelector('[data-conv-id="lt-log"][data-body-ready]', { timeout: 15_000 });
    const standing = () =>
      page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>(".oh-key")]
          .filter((k) => k.dataset.shown === undefined && getComputedStyle(k).display !== "none")
          .map((k) => k.textContent),
      );
    expect(await page.locator(".oh-key").count()).toBeGreaterThan(0);
    expect(await standing()).toEqual([]);
    // The control: the old kit's base sheet as a body that brought it stood it, its key rule unguarded (the kit's
    // sheet now passes over its own parts: its guard is taken off here), stands the caps up, so the reading above
    // can see one.
    const guarded = 'kbd:where(:not([class^="oh-"], [class*=" oh-"])){';
    const sheet = readFileSync(resolve(process.cwd(), "packages/ui/src/base.css"), "utf8");
    expect(sheet).toContain(guarded);
    await page.addStyleTag({ content: sheet.replace(guarded, "kbd{") });
    expect((await standing()).length).toBeGreaterThan(0);
    await page.close();
  }, 60_000);
});

describe("the panel's menus in a real browser", () => {
  /*
   * A menu comes out of the control that opened it (the kit's K3: a verb's press hands its element): the Tag menu ends
   * at its opener's right edge, the Resurface chooser starts at the Resurface button's left edge, and More's own
   * menu ends at More. The day picker that "Pick a date" opens stands where the chooser stood. This case
   * exercises Tag folded into More so the anchor is the button that opened that menu.
   */
  it("at 1440 the Tag menu ends at its button, the Resurface chooser starts at its button and its day picker, More's menu ends at More", async () => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(`${ORIGIN}/?open=lt-journal&screen=reading`);
    await page.waitForSelector('[data-conv-id="lt-journal"][data-body-ready]', { timeout: 15_000 });
    const panel = page.getByRole("toolbar", { name: "Actions" });
    await page.evaluate(() => document.fonts.ready);
    // Widen the list if necessary so Tag folds into More while Resurface stays on the toolbar.
    const tag = panel.getByRole("button", { name: "Tag", exact: true });
    if (await tag.isVisible()) {
      const trigger = (await tag.boundingBox())!;
      await tag.click();
      const menu = page.getByRole("menu", { name: "Tag", exact: true });
      const edge = (await menu.boundingBox())!;
      expect(
        Math.abs(edge.x + edge.width - (trigger.x + trigger.width)),
        "the Tag menu ends at the Tag button that opened it",
      ).toBeLessThanOrEqual(1);
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "detached" });
    }
    const listWidth = page.getByRole("separator", { name: "List width" });
    for (let step = 0; step < 8 && (await tag.isVisible()); step++) {
      await listWidth.press("ArrowRight");
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
    }
    if (await tag.isVisible()) {
      await tag.evaluate((button) => {
        const bar = button.parentElement!;
        const rank = Number(button.dataset.rank);
        const gap = parseFloat(getComputedStyle(bar).columnGap) || 0;
        const higher = [...bar.querySelectorAll<HTMLElement>("[data-rank]")]
          .filter((verb) => !verb.hidden && Number(verb.dataset.rank) > rank)
          .reduce((width, verb) => {
            const style = getComputedStyle(verb);
            return (
              width + verb.offsetWidth + parseFloat(style.marginLeft) + parseFloat(style.marginRight) + gap
            );
          }, 0);
        bar.parentElement!.style.maxWidth = `${bar.scrollWidth - Math.ceil(higher + button.offsetWidth / 2)}px`;
      });
      await tag.waitFor({ state: "hidden" });
    }
    const box = async (name: string) =>
      (await panel.getByRole("button", { name, exact: true }).boundingBox())!;
    const opened = async (button: string, menu: string) => {
      await panel.getByRole("button", { name: button, exact: true }).click();
      const b = (await page.getByRole("menu", { name: menu, exact: true }).boundingBox())!;
      await page.keyboard.press("Escape");
      await page.getByRole("menu").waitFor({ state: "detached" });
      return b;
    };
    expect(await tag.isVisible()).toBe(false);
    const more = await box("More");
    await panel.getByRole("button", { name: "More", exact: true }).click();
    await page
      .getByRole("menu", { name: "More", exact: true })
      .getByRole("menuitem", { name: "Tag", exact: true })
      .click();
    const tagMenu = (await page.getByRole("menu", { name: "Tag", exact: true }).boundingBox())!;
    expect(
      Math.abs(tagMenu.x + tagMenu.width - (more.x + more.width)),
      "the Tag menu ends at the More button that opened it",
    ).toBeLessThanOrEqual(1);
    await page.keyboard.press("Escape");
    await page.getByRole("menu").waitFor({ state: "detached" });
    const resurface = await box("Resurface");
    const chooser = await opened("Resurface", "Resurface");
    expect(
      Math.abs(chooser.x - resurface.x),
      "the Resurface chooser starts at its button",
    ).toBeLessThanOrEqual(1);
    const moreMenu = await opened("More", "More");
    expect(
      Math.abs(moreMenu.x + moreMenu.width - (more.x + more.width)),
      "More's menu ends at More",
    ).toBeLessThanOrEqual(1);
    await panel.getByRole("button", { name: "Resurface", exact: true }).click();
    await page.getByRole("menuitem", { name: "Pick a date", exact: true }).click();
    const picker = (await page.getByRole("menu", { name: "Pick a date", exact: true }).boundingBox())!;
    expect(
      Math.abs(picker.x - resurface.x),
      "the day picker stands where the chooser stood",
    ).toBeLessThanOrEqual(1);
    await page.close();
  }, 60_000);
});

it.each([540, 1000])(
  "steps the heading back in every room (%i high)",
  async (height) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height }, reducedMotion: "reduce" });
    try {
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
      );
      await page.goto(`${ORIGIN}/?open=rd-a&read=1&screen=reading`);
      const heading = page.locator(".oh-readinghead-subject");
      const short = page.locator(".oh-readinghead-short");
      await heading.evaluate((el) => el.parentElement!.parentElement!.scrollTo(0, 315));
      const opacity = () => short.evaluate((el) => getComputedStyle(el).opacity);
      await expect.poll(opacity).toBe("1");
      await heading.evaluate((el) => el.parentElement!.parentElement!.scrollTo(0, 0));
      await expect.poll(opacity).toBe("0");
      expect(await heading.isVisible()).toBe(true);
    } finally {
      await page.close();
    }
  },
  20_000,
);

it.each([
  ["paper", "single"],
  ["paper", "thread"],
  ["mono", "single"],
  ["mono", "thread"],
])(
  "uses the compact display face and solid ground for %s %s at 540 high",
  async (face, kind) => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 540 }, reducedMotion: "reduce" });
    try {
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
      );
      const fixture = kind === "single" ? "open=rd-a&read=1&solo=1" : "open=rd-a&read=1";
      await page.goto(`${ORIGIN}/?${fixture}&screen=reading&face=${face}`);
      const port = page.locator("[data-reading-scroll]");
      const head = port.locator(".oh-readinghead[data-back]");
      await port.locator(".oh-readinghead-subject").waitFor();
      await port.evaluate((el) => {
        el.scrollTop = 315;
      });
      await head.waitFor();
      const compact = head.locator(".oh-readinghead-short-text");
      expect.soft(await compact.evaluate((el) => el.classList.contains("oh-display"))).toBe(true);
      const style = await head.evaluate((el) => {
        const full = getComputedStyle(el.querySelector(".oh-readinghead-subject")!);
        const compact = getComputedStyle(el.querySelector(".oh-readinghead-short-text")!);
        const port = el.closest("[data-reading-scroll]")!;
        const header = el.getBoundingClientRect();
        const view = port.getBoundingClientRect();
        return {
          display: [compact.fontFamily, compact.fontWeight, compact.color],
          full: [full.fontFamily, full.fontWeight, full.color],
          size:
            parseFloat(compact.fontSize) *
            new DOMMatrixReadOnly(getComputedStyle(el.querySelector(".oh-readinghead-short")!).transform).a,
          title: parseFloat(getComputedStyle(el).getPropertyValue("--t-ui")),
          wrapping: [compact.textWrap, compact.overflowWrap],
          overlay: getComputedStyle(el, "::after").content,
          edges: [Math.abs(header.left - view.left), Math.abs(header.right - (view.left + port.clientWidth))],
        };
      });
      expect.soft(style.display).toEqual(style.full);
      expect.soft(style.size).toBeCloseTo(style.title, 2);
      expect.soft(style.overlay).toBe("none");
      expect(style.wrapping).toEqual(["balance", "anywhere"]);
      for (const edge of style.edges) expect(edge).toBeLessThanOrEqual(1);
    } finally {
      await page.close();
    }
  },
  20_000,
);

it("keeps the full sticky Paper heading solid while letter text passes underneath", async () => {
  const page = await browser!.newPage({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "reduce",
  });
  try {
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(`${ORIGIN}/?open=rd-a&read=1&screen=reading`);
    const heading = page.getByRole("heading", { name: "Open studio: the plan" });
    await page.getByRole("button", { name: /^Message 1 of 3/ }).click();
    const fade = () =>
      heading.evaluate((heading) => {
        const edge = getComputedStyle(heading.parentElement!, "::after");
        return edge.content === "none" ? null : [edge.height, edge.backgroundImage];
      });
    await expect.poll(fade).toBeNull();
    await heading.evaluate((heading) => heading.parentElement!.parentElement!.scrollBy(0, 300));
    await expect
      .poll(() => heading.evaluate((el) => el.closest("[data-reading-scroll]")!.scrollTop))
      .toBeGreaterThan(200);
    expect(await fade()).toBeNull();
    await heading.evaluate((heading) => heading.parentElement!.parentElement!.scrollTo(0, 0));
    await expect.poll(fade).toBeNull();
  } finally {
    await page.close();
  }
}, 20_000);

it("keeps the first letters of the sender's name beside a long time in large text on a phone", async () => {
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(`${ORIGIN}/?device=phone&open=lt-order&screen=reading`);
    const head = page.locator("[data-read-column] .oh-messagehead").first();
    await head.waitFor();
    await page.evaluate(() => {
      /* Text size 150 percent, as Settings stamps it. */
      document.documentElement.style.setProperty("zoom", "1.5");
      document.documentElement.style.setProperty("--ui-zoom", "1.5");
      return document.fonts.ready;
    });
    const seen = await head.evaluate((el) => {
      const name = el.querySelector<HTMLElement>(".oh-messagehead-name")!;
      const when = el.querySelector<HTMLElement>(".oh-messagehead-when")!;
      name.textContent = "Nora Meyer";
      when.textContent = "yesterday 01:01";
      const letters = document.createRange();
      letters.setStart(name.firstChild!, 0);
      letters.setEnd(name.firstChild!, 3);
      const right = (box: DOMRect) => Math.round(box.right);
      const card = el.closest(".oh-message")!.getBoundingClientRect();
      return {
        cut: right(letters.getBoundingClientRect()) - right(name.getBoundingClientRect()),
        room: right(card) - right(when.getBoundingClientRect()),
      };
    });
    expect(seen.cut, "the name's first three letters").toBeLessThanOrEqual(0);
    expect(seen.room, "the letter's edge after the time").toBeGreaterThan(8);
  } finally {
    await page.close();
  }
}, 20_000);

/* In January nearly every letter is of another year, and its day is longer by that year. */
it.each([
  ["chromium", 360],
  ["chromium", 390],
  ["webkit", 360],
  ["webkit", 390],
] as const)(
  "keeps the sender's whole name beside a day of another year, %s %i wide",
  async (engine, width) => {
    const own = engine === "webkit" ? await webkit.launch() : null;
    const page = await (own ?? browser!).newPage({
      viewport: { width, height: 780 },
      hasTouch: true,
      isMobile: true,
    });
    try {
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
      );
      for (const query of ["solo", "solo&lang=de"]) {
        await page.goto(`${ORIGIN}/?read=1&open=rd-c&newyear&viewport&device=phone&${query}`);
        const head = page.locator("[data-read-column] .oh-messagehead").first();
        await head.waitFor();
        await page.evaluate(() => document.fonts.ready);
        const seen = await head.evaluate((el) => {
          const name = el.querySelector<HTMLElement>(".oh-messagehead-name")!;
          const when = el.querySelector<HTMLElement>(".oh-messagehead-when")!;
          const words = document.createRange();
          words.selectNodeContents(when);
          const lines = new Set([...words.getClientRects()].map((box) => Math.round(box.top)));
          const card = el.closest(".oh-message")!.getBoundingClientRect();
          return {
            name: name.textContent,
            cut: name.scrollWidth > name.clientWidth,
            when: when.textContent!,
            lines: lines.size,
            room: Math.round(card.right - when.getBoundingClientRect().right),
            tall: Math.round(el.querySelector(".oh-messagehead-tools")!.getBoundingClientRect().height),
          };
        });
        expect(seen).toMatchObject({ name: "Flurina Caduff", cut: false });
        expect(seen.lines, "the day breaks once at most").toBeLessThanOrEqual(2);
        expect(seen.when).toMatch(/ 9 Nov\.? 2026 \d\d:00$/);
        expect(seen.room, "the letter's edge after the day").toBeGreaterThan(8);
        expect(seen.tall, "the head is no taller for it").toBeLessThanOrEqual(44);
      }
      /* Without a name the address stands in its place: a long one gives way, not the day and the menu. */
      await page.goto(`${ORIGIN}/?read=1&open=rd-c&newyear&viewport&device=phone&solo&nameless`);
      const head = page.locator("[data-read-column] .oh-messagehead").first();
      await head.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const ends = await head.evaluate((el) => {
        const edge = el.closest(".oh-message")!.getBoundingClientRect().right;
        const room = (part: string) =>
          Math.round(edge - el.querySelector(part)!.getBoundingClientRect().right);
        return { day: room(".oh-messagehead-when"), tools: room(".oh-messagehead-tools") };
      });
      expect(ends.day, "the letter's edge after the day").toBeGreaterThan(8);
      expect(ends.tools, "the letter's edge after the menu").toBeGreaterThan(8);
    } finally {
      await page.close();
      await own?.close();
    }
  },
  40_000,
);

it("preserves the spaces after commas in folded recipients", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(`${ORIGIN}/?all=1&open=lt-log&screen=reading`);
    const recipients = page.locator(".oh-messagehead-to[data-folded]");
    await recipients.waitFor();
    const separators = await recipients
      .locator("span")
      .evaluateAll((nodes) =>
        nodes.filter((node) => node.textContent === ", ").map((node) => getComputedStyle(node).whiteSpace),
      );
    expect(separators).toContain("pre");
    expect(separators.every((value) => value === "pre")).toBe(true);
  } finally {
    await page.close();
  }
}, 20_000);

it.each([
  { face: "paper", scheme: "light", width: 1440, height: 900 },
  { face: "mono", scheme: "light", width: 1440, height: 900 },
  { face: "paper", scheme: "dark", width: 1440, height: 540 },
  { face: "paper", scheme: "dark", width: 2000, height: 540 },
])(
  "covers the scrolled letter across and above the $face $scheme heading at $width",
  async ({ face, scheme, width, height }) => {
    const page = await browser!.newPage({
      viewport: { width, height },
      reducedMotion: "reduce",
    });
    try {
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
      );
      await page.goto(`${ORIGIN}/?open=rd-a&read=1&screen=reading&face=${face}&scheme=${scheme}`);
      const letter = page.locator('[data-conv-id="rd-a"][data-body-ready]');
      await letter.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const { leftGap, rightGap, topGap, clip, textUnderHead } = await page
        .locator(".oh-readinghead")
        .evaluate(async (head) => {
          const scroller = head.parentElement!;
          scroller.scrollTop = 315;
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          await Promise.all(head.getAnimations({ subtree: true }).map((animation) => animation.finished));
          const port = scroller.getBoundingClientRect();
          const box = head.getBoundingClientRect();
          const left = port.left + scroller.clientLeft;
          const right = left + scroller.clientWidth;
          const top = port.top + scroller.clientTop;
          const walker = document.createTreeWalker(
            scroller.querySelector('[data-conv-id="rd-a"]')!,
            NodeFilter.SHOW_TEXT,
          );
          const range = document.createRange();
          let textUnderHead = false;
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!node.textContent?.startsWith("Line ")) continue;
            range.selectNodeContents(node);
            textUnderHead ||= [...range.getClientRects()].some(
              (text) => text.top < box.bottom && text.bottom > top,
            );
          }
          return {
            leftGap: Math.abs(box.left - left),
            rightGap: Math.abs(box.right - right),
            topGap: box.top - top,
            clip: {
              x: Math.ceil(left),
              y: Math.ceil(top),
              width: Math.floor(right) - Math.ceil(left),
              height: Math.floor(box.bottom) - Math.ceil(top),
            },
            textUnderHead,
          };
        });
      expect(leftGap).toBeLessThanOrEqual(1);
      expect(rightGap).toBeLessThanOrEqual(1);
      expect(textUnderHead).toBe(true);
      expect(
        topGap,
        "the sticky heading leaves no exposed strip at the top of the scrollport",
      ).toBeLessThanOrEqual(0);
      // Hiding the letter without moving it must change no pixels from the scrollport's top through the heading.
      const visible = await page.screenshot({ clip });
      await letter.evaluate((el) => el.style.setProperty("visibility", "hidden"));
      const hidden = await page.screenshot({ clip });
      expect(visible.equals(hidden), "the letter paints through the heading or along its edges").toBe(true);
    } finally {
      await page.close();
    }
  },
  20_000,
);

it("opens a short final letter at the bottom and can still scroll to the first", async () => {
  const { readerStatesPage } = await import("./reader-states.mjs");
  const threadHtml = await readerStatesPage("packages/app/test/states/squares-reader-1-page.tsx");
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: threadHtml }),
    );
    await page.goto(`${ORIGIN}/?n=6&whole=1&open=5&firstUnread=4`);
    const group = page.getByRole("group", { name: /^6 messages,/ });
    const here = (position: number) =>
      group
        .getByRole("button", { name: new RegExp(`^Message ${position} of 6 `) })
        .and(group.locator('[aria-current="true"]'));
    const letter = page.locator('[data-conv-id="w5"]');
    await here(6).waitFor();
    const at = await letter.evaluate((panel) => {
      const scroll = panel.closest("[data-reading-scroll]")!;
      const head = scroll.querySelector(".oh-readinghead")!;
      const top = panel.getBoundingClientRect().top;
      return {
        fromEnd: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
        visible: top >= head.getBoundingClientRect().bottom && top < scroll.getBoundingClientRect().bottom,
      };
    });
    expect(at.fromEnd).toBeLessThanOrEqual(1);
    expect(at.visible).toBe(true);

    await letter.hover();
    await page.mouse.wheel(0, -10_000);
    await here(1).waitFor();
  } finally {
    await page.close();
  }
}, 60_000);

it.each([6, 12])(
  "opens %i letters with the short newest one resting on the panel from its first paint, as a hand scroll leaves it",
  async (n) => {
    const { readerStatesPage } = await import("./reader-states.mjs");
    const threadHtml = await readerStatesPage("packages/app/test/states/squares-reader-1-page.tsx");
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    try {
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: threadHtml }),
      );
      /* Every painted frame from the start: how far the newest letter's end stands above the panel, read in the task
         right after the frame's paint (a frame callback reads before the layout's own corrections), once the typefaces
         stand. */
      await page.addInitScript(() => {
        const gaps: number[] = [];
        Object.assign(window, { gaps });
        const after = new MessageChannel();
        after.port1.onmessage = () => {
          const letter = [...document.querySelectorAll("[data-reading-scroll] [data-conv-id]")].at(-1);
          const foot = document.querySelector('.oh-sheet[data-kind="reading"] > .oh-sheet-foot');
          if (letter?.hasAttribute("data-body-ready") && foot && document.fonts.status === "loaded")
            gaps.push(foot.getBoundingClientRect().top - letter.getBoundingClientRect().bottom);
          requestAnimationFrame(tick);
        };
        const tick = () => after.port2.postMessage(null);
        requestAnimationFrame(tick);
      });
      await page.goto(`${ORIGIN}/?n=${n}`);
      const latest = page.locator(`[data-conv-id="w${n - 1}"][aria-current="true"][data-body-ready]`);
      await latest.waitFor();
      const port = page.locator("[data-reading-scroll]");
      const gap = () =>
        latest.evaluate((letter) => {
          const foot = document.querySelector('.oh-sheet[data-kind="reading"] > .oh-sheet-foot')!;
          return foot.getBoundingClientRect().top - letter.getBoundingClientRect().bottom;
        });
      await page.waitForTimeout(500);
      const opened = await gap();
      expect(opened, "the newest letter's end stands just above the panel").toBeGreaterThanOrEqual(0);
      expect(opened, "no empty room stands between the newest letter and the panel").toBeLessThanOrEqual(64);
      const painted = (await page.evaluate(() => (window as unknown as { gaps: number[] }).gaps)).filter(
        (g) => Math.abs(g - opened) > 2,
      );
      expect(painted, "no frame drew the newest letter anywhere else first").toEqual([]);
      // A hand scroll up and back to the end leaves it exactly there.
      await latest.hover();
      await page.mouse.wheel(0, -300);
      await expect.poll(() => port.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
      await page.mouse.wheel(0, 5000);
      await expect
        .poll(() => port.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
        .toBeLessThanOrEqual(1);
      expect(Math.abs((await gap()) - opened)).toBeLessThanOrEqual(1);
    } finally {
      await page.close();
    }
  },
  60_000,
);

it("lands the last message at the bottom after jumping away in a short thread", async () => {
  const { readerStatesPage } = await import("./reader-states.mjs");
  const threadHtml = await readerStatesPage("packages/app/test/states/squares-reader-1-page.tsx");
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: threadHtml }),
    );
    await page.goto(`${ORIGIN}/?n=6&whole=1&open=5&firstUnread=4`);
    const heading = page.getByRole("heading", { name: "Q3 plan" });
    const group = page.getByRole("group", { name: /^6 messages,/ });
    const square = (position: number) =>
      group.getByRole("button", { name: new RegExp(`^Message ${position} of 6 `) });
    await expect.poll(() => square(6).getAttribute("aria-current")).toBe("true");
    await square(1).click();
    await expect.poll(() => square(1).getAttribute("aria-current")).toBe("true");
    await square(6).click();
    await expect.poll(() => square(6).getAttribute("aria-current")).toBe("true");
    const landing = await heading.evaluate((h) => {
      const scroll = h.closest("[data-reading-scroll]")!;
      const panel = scroll.querySelector('[data-conv-id="w5"]')!;
      const top = panel.getBoundingClientRect().top;
      return {
        fromEnd: scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop,
        visible:
          top >= h.parentElement!.getBoundingClientRect().bottom &&
          top < scroll.getBoundingClientRect().bottom,
      };
    });
    expect(landing.fromEnd).toBeLessThanOrEqual(1);
    expect(landing.visible).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

it.each([
  { width: 390, height: 844, axis: "head", dx: -75, dy: 0, pointer: "coarse" },
  { width: 719, height: 781, axis: "head", dx: -75, dy: 0, pointer: "coarse" },
  { width: 719, height: 781, axis: "head", dx: -75, dy: 0, pointer: "fine" },
  { width: 1000, height: 781, axis: "head", dx: -75, dy: 0, pointer: "fine" },
  { width: 1100, height: 781, axis: "column", dx: 0, dy: -165, pointer: "fine" },
  { width: 1000, height: 781, axis: "column", dx: 0, dy: -165, pointer: "coarse" },
])(
  "walks a long $axis run at $width px under a finger and still selects on tap with a $pointer primary pointer",
  async ({ width, height, axis, dx, dy, pointer }) => {
    const { readerStatesPage } = await import("./reader-states.mjs");
    const threadHtml = await readerStatesPage("packages/app/test/states/squares-reader-1-page.tsx");
    const page = await browser!.newPage({
      viewport: { width, height },
      reducedMotion: "reduce",
      hasTouch: true,
      isMobile: true,
    });
    try {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      await page.route("**/*", (route) =>
        route.request().url().startsWith(ORIGIN)
          ? route.fulfill({ contentType: "text/html", body: threadHtml })
          : route.abort(),
      );
      const mailCount = 160;
      const start = 80;
      await page.goto(
        `${ORIGIN}/?n=${mailCount}&open=${start}&device=phone${pointer === "fine" ? "&fine" : ""}${axis === "column" && pointer === "coarse" ? "&column" : ""}`,
      );
      const group = page.getByRole("group", { name: new RegExp(`^${mailCount} messages, \\d+ unread$`) });
      const here = () => group.locator("[data-here]").getAttribute("data-square").then(Number);
      const latest = page.locator(`[data-conv-id="w${mailCount - 1}"][aria-current="true"][data-body-ready]`);
      await latest.waitFor({ state: "attached", timeout: 15_000 });
      await group
        .locator(`[data-here][data-square="${mailCount - 1}"]`)
        .waitFor({ state: "visible", timeout: 15_000 });
      expect(await here()).toBe(mailCount - 1);
      // The newest body draws first. Wait for the older text and fonts before measuring
      // the interior, or the letters above it can still change height under the finger.
      await page.waitForFunction((count) => {
        const bodies = document.querySelectorAll("[data-reading-scroll] [data-conv-id] [data-read-body]");
        return bodies.length === count && [...bodies].every((body) => body.textContent?.trim());
      }, mailCount);
      await page.evaluate(() => document.fonts.ready);
      await page.locator("[data-reading-scroll]").evaluate((port, start) => {
        const top = port.getBoundingClientRect().top;
        const stop = port.closest("[data-read-column]")?.querySelector("[data-read-stop]");
        const bottom = Math.min(top + port.clientHeight, stop?.getBoundingClientRect().top ?? Infinity);
        const letter = port.querySelector(`[data-conv-id="w${start}"]`)!;
        const line = top + (bottom - top) * 0.3;
        port.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
        // Put the reading line inside this letter, clear of both boundaries.
        const box = letter.getBoundingClientRect();
        port.scrollTop += box.top + box.height / 2 - line;
      }, start);
      await expect.poll(here).toBe(start);
      expect(await page.locator("html").getAttribute("data-touch")).toBe(pointer === "coarse" ? "1" : "0");
      expect(await group.getAttribute("data-axis")).toBe(axis);
      const state = () =>
        group.evaluate((el) => ({
          before: Number(el.firstElementChild?.textContent?.replace(/^\+/, "")),
          scroll: document.querySelector("[data-reading-scroll]")!.scrollTop,
          background: [window.scrollY, document.querySelector(".fr-list")?.scrollTop ?? 0],
        }));
      const before = await state();
      const cdp = await page.context().newCDPSession(page);
      const currentSquare = group.locator("[data-here]");
      if (axis === "column") {
        await currentSquare.tap({ trial: true });
      } else {
        // A trial tap can scroll the sticky heading and move the reading line.
        await expect
          .poll(() =>
            currentSquare.evaluate((square) => {
              const { x, y, width, height } = square.getBoundingClientRect();
              return square.contains(document.elementFromPoint(x + width / 2, y + height / 2));
            }),
          )
          .toBe(true);
        expect(await here()).toBe(start);
      }
      const current = (await currentSquare.boundingBox())!;
      const pitch = axis === "head" ? current.width : current.height;
      const x = current.x + current.width / 2;
      const y = current.y + current.height / 2;
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      for (let step = 1; step <= 10; step++) {
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: x + (dx * step) / 10, y: y + (dy * step) / 10 }],
        });
        // Let Chromium process each touch sample in its own frame before sending the next.
        await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
        if (step === 5) {
          await expect
            .poll(here, { timeout: 4_000 })
            .toBe(start + Math.round(Math.hypot(dx, dy) / 2 / pitch));
        }
      }
      const end = start + Math.round(Math.hypot(dx, dy) / pitch);
      await expect.poll(here).toBe(end);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      const after = await state();
      expect(after.scroll).toBeGreaterThan(before.scroll);
      expect(after.before).toBeGreaterThan(before.before);
      expect(after.background).toEqual(before.background);
      expect(await page.getByRole("dialog", { name: "More" }).count()).toBe(0);
      await page.evaluate(
        () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
      );
      await group.locator(`[data-square="${end - 1}"]`).tap();
      await expect.poll(here, { timeout: 4_000 }).toBe(end - 1);
      expect(errors).toEqual([]);
    } finally {
      await page.close();
    }
  },
  25_000,
);

it.each(["no-preference", "reduce"] as const)(
  "uses the Calendar column motion on Mail entry with motion preference %s",
  async (reducedMotion) => {
    const { readerStatesPage } = await import("./reader-states.mjs");
    const threadHtml = await readerStatesPage("packages/app/test/states/squares-reader-1-page.tsx");
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion });
    try {
      await page.addInitScript(() => {
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (...args: Parameters<typeof animate>) {
          const result = animate.apply(this, args);
          const column = this.closest(".fr-main > :is(.fr-list, .fr-reading, .fr-wide)");
          if (column && (this === column || this.parentElement === column.firstElementChild)) {
            const effect = result.effect as KeyframeEffect;
            this.dispatchEvent(
              new CustomEvent("column-arrival", {
                bubbles: true,
                detail: {
                  reading: column.classList.contains("fr-reading"),
                  whole: this === column,
                  motion: { frames: effect.getKeyframes(), timing: effect.getTiming() },
                },
              }),
            );
          }
          return result;
        };
        const arrivals: unknown[] = [];
        Object.assign(window, { arrivals });
        document.addEventListener("column-arrival", (event) => arrivals.push((event as CustomEvent).detail));
      });
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ contentType: "text/html", body: threadHtml }),
      );
      const arrivals = () =>
        page.evaluate(
          () =>
            (
              window as Window & {
                arrivals?: {
                  reading: boolean;
                  whole: boolean;
                  motion: { frames: ComputedKeyframe[]; timing: EffectTiming };
                }[];
              }
            ).arrivals ?? [],
        );
      await page.goto(`${ORIGIN}/?switch&motion=full&n=6`);
      const open = page.getByRole("button", { name: "Q3 plan" });
      await open.waitFor();
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          }),
      );
      if (reducedMotion === "no-preference") {
        await expect.poll(async () => new Set((await arrivals()).map(({ reading }) => reading)).size).toBe(2);
      }
      const boot = await arrivals();
      if (reducedMotion === "reduce") expect(boot).toEqual([]);
      expect(boot.some(({ whole }) => whole)).toBe(false);

      await open.click();
      await page.getByRole("heading", { name: "Q3 plan" }).waitFor();
      expect(await arrivals()).toEqual(boot);

      await page.getByRole("button", { name: "ohcal · Calendar", exact: true }).click();
      await page.getByRole("heading", { name: "Calendar week" }).waitFor();
      await expect.poll(async () => (await arrivals()).length).toBe(boot.length + 1);
      await page.getByRole("button", { name: "ohmail · Mail", exact: true }).click();
      await page.getByRole("heading", { name: "Q3 plan" }).waitFor();
      await expect.poll(async () => (await arrivals()).length).toBe(boot.length + 3);

      const entries = (await arrivals()).slice(boot.length);
      expect(entries.every(({ whole }) => whole)).toBe(true);
      const [calendar, mail, reader] = entries.map(({ motion }) => motion);
      expect(mail).toEqual(calendar);
      for (const { reading, motion } of boot) expect(motion).toEqual(reading ? reader : mail);
      expect(reader?.timing.delay).toBe(2 * (mail?.timing.delay ?? 0));
      if (reducedMotion === "reduce") {
        expect(mail?.frames.map((frame) => frame.transform)).toEqual([undefined, undefined]);
      } else {
        expect(mail?.frames[0]?.transform).toBe("translateY(8px)");
      }
    } finally {
      await page.close();
    }
  },
  60_000,
);

it("anchors the reader menu when opened during Mail entry", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.addInitScript(() => {
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args: Parameters<typeof animate>) {
        const result = animate.apply(this, args);
        if (this.matches(".fr-main > .fr-reading > :first-child > *")) {
          result.pause();
          result.currentTime = 100;
        }
        return result;
      };
    });
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?open=lt-journal&screen=reading&motion=full`);
    const button = page.getByRole("button", { name: "Resurface", exact: true });
    const reader = page.getByRole("region", { name: "Reading", exact: true });
    const entryPaused = () =>
      reader.evaluate((node) =>
        node.getAnimations({ subtree: true }).some((animation) => animation.playState === "paused"),
      );
    await expect.poll(entryPaused).toBe(true);
    await button.evaluate((node) => {
      const animatedPart = node.closest(".fr-reading > :first-child > *")!;
      node.addEventListener(
        "pointerdown",
        (event) => {
          if (event.isTrusted)
            node.setAttribute("data-press-transform", getComputedStyle(animatedPart).transform);
        },
        { once: true },
      );
    });
    await button.click();
    expect(await entryPaused()).toBe(false);
    const menu = page.getByRole("menu", { name: "Resurface", exact: true });
    await menu.waitFor();
    expect(
      await menu.evaluate((node) => {
        const { x, y, width, height } = node.parentElement!.getBoundingClientRect();
        return { x, y, width, height };
      }),
    ).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
    await expect
      .poll(async () => {
        const box = (await button.boundingBox())!;
        const overlay = (await menu.boundingBox())!;
        return Math.abs(overlay.x - box.x);
      })
      .toBeLessThanOrEqual(1);
    expect(await button.getAttribute("data-press-transform")).toBe("none");
  } finally {
    await page.close();
  }
}, 20_000);

it.each([
  ["phone", 390, 844],
  ["fold", 719, 841],
] as const)(
  "opens Mail on %s without sliding the whole frame",
  async (device, width, height) => {
    const page = await browser!.newPage({ viewport: { width, height }, reducedMotion: "no-preference" });
    try {
      await page.addInitScript(() => {
        const animate = Element.prototype.animate;
        Element.prototype.animate = function (...args: Parameters<typeof animate>) {
          const result = animate.apply(this, args);
          if (this.matches(".fr-frame")) result.pause();
          return result;
        };
      });
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?device=${device}&open=lt-journal&screen=reading&motion=full`);
      await page.getByRole("toolbar", { name: "Actions" }).waitFor();
      const moving = await page.locator(".fr-frame").evaluate(
        (frame) =>
          new Promise<number>((done) => {
            requestAnimationFrame(() => requestAnimationFrame(() => done(frame.getAnimations().length)));
          }),
      );
      expect(moving).toBe(0);
    } finally {
      await page.close();
    }
  },
  20_000,
);

readerLayoutCases();
threadPictureCases();

readerHeadingCases(
  () => ({ browser: browser!, html, baseCss: readFileSync(resolve("packages/ui/src/base.css"), "utf8") }),
  ORIGIN,
);

const actionOrigin = "http://localhost:49151";
let actionsHtml: string | undefined;

async function actionReader(phone: boolean, query = "") {
  const { readerStatesPage } = await import("./reader-states.mjs");
  actionsHtml ??= await readerStatesPage("packages/app/test/states/reader-action-page.tsx");
  const context = await browser!.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    hasTouch: phone,
    isMobile: phone,
  });
  await context.route(`${actionOrigin}/**`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: actionsHtml }),
  );
  const page = await context.newPage();
  await page.goto(actionOrigin + query);
  return { context, page };
}

it.each([false, true])("keeps the contact open for a browser clipboard refusal (touch=%s)", async (phone) => {
  const { context, page } = await actionReader(phone);
  try {
    // Chromium denies every permission outside this explicit grant for the origin.
    await context.grantPermissions(["geolocation"], { origin: actionOrigin });
    expect(
      await page.evaluate(
        async () => (await navigator.permissions.query({ name: "clipboard-write" as PermissionName })).state,
      ),
    ).toBe("denied");
    const sender = page.getByRole("button", { name: /^Robin / });
    // On the name: a date with its year reaches the middle of the line on a phone.
    await (phone ? sender.tap({ position: { x: 60, y: 24 } }) : sender.click());
    const card = page.getByRole("dialog", { name: "Options for Robin" });
    const copy = card.getByRole("button", { name: "Copy address" });
    await (phone ? copy.tap() : copy.click());
    await card.getByText("The address could not be copied. Try again.").waitFor({ timeout: 3000 });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: actionOrigin });
    await (phone ? copy.tap() : copy.click());
    await card.waitFor({ state: "hidden", timeout: 3000 });
    expect(
      await page.evaluate(async () => (await navigator.clipboard.readText()) === "robin@sample.invalid"),
    ).toBe(true);
  } finally {
    await context.close();
  }
});

it("keeps the next Tab in the desktop reader after the forwarding warning is dismissed", async () => {
  const { context, page } = await actionReader(false);
  try {
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    const column = page.locator("[data-read-column]");
    const forward = column.getByRole("button", { name: "Forward" });
    // A pointer can activate a reader control without giving it keyboard focus.
    await forward.evaluate((button) =>
      button.addEventListener("mousedown", (event) => event.preventDefault()),
    );
    await forward.click();
    const warning = page.getByRole("alertdialog", { name: "Forward this message" });
    await expect
      .poll(async () => ({ visible: await warning.isVisible(), pageErrors }), { timeout: 3000 })
      .toEqual({ visible: true, pageErrors: [] });
    await page.mouse.click(10, 10);
    await warning.waitFor({ state: "hidden", timeout: 3000 });
    expect(await forward.evaluate((button) => button === document.activeElement)).toBe(true);
    await page.keyboard.press("Tab");
    expect(await column.evaluate((reader) => reader.contains(document.activeElement))).toBe(true);
  } finally {
    await context.close();
  }
});

it.each([false, true])(
  "keeps the thread reply pill short when reading an earlier message (touch=%s)",
  async (phone) => {
    const { readerStatesPage } = await import("./reader-states.mjs");
    const thread = await readerStatesPage("packages/app/test/states/squares-reader-1-page.tsx");
    const page = await browser!.newPage({
      viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
      hasTouch: phone,
      isMobile: phone,
    });
    try {
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: thread }),
      );
      await page.goto(`${ORIGIN}/?n=3&device=${phone ? "phone" : "desktop"}`);
      const middle = page.getByRole("button", { name: /^Message 2 of 3/ });
      await (phone ? middle.tap() : middle.click());
      await expect.poll(() => middle.getAttribute("aria-current")).toBe("true");
      const panel = page.getByRole("toolbar", { name: "Actions" });
      const reply = panel.getByRole("button", { name: /^Reply to the latest message/ });
      await reply.waitFor({ state: "visible", timeout: 3000 });
      const label = reply.locator(".oh-actionpanel-label");
      expect(await label.isVisible()).toBe(true);
      expect(await label.innerText()).toBe("Reply");
      expect(
        await panel.getByRole("button", { name: "Reply to the latest message", exact: true }).count(),
      ).toBe(1);
    } finally {
      await page.close();
    }
  },
);

it("wraps a long sent-forward audience within the phone reader", async () => {
  const { context, page } = await actionReader(true, "/?longAudience");
  try {
    const audience = page.getByText(/^Forwarded to W/, { exact: false });
    await audience.waitFor({ timeout: 5000 });
    expect(await audience.evaluate((line) => line.scrollWidth - line.clientWidth)).toBeLessThanOrEqual(1);
  } finally {
    await context.close();
  }
});

threadSquaresEntryCases(() => ({ browser: browser!, html }));
readerTurnCases(
  () => browser!,
  async (page) => {
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ contentType: "text/html; charset=utf-8", body: html }),
    );
    return ORIGIN;
  },
);
