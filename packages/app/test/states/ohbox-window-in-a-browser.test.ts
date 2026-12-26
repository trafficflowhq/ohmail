/**
 * THE OHBOX'S LIST WINDOW, IN A REAL BROWSER. The window measures every node that carries `data-index` in its
 * scroller; a part drawn inside a row that carried one too would be measured as a row of its own, and the list
 * would never come to rest. jsdom has no layout, so only Chromium sees it. Read on the Ohbox's states page: the
 * registered default state, and the same list with some hundred more rows, conversations among them.
 */
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { phoneOverlayCases } from "./phone-overlays.cases.js";
import { readerStatesPage } from "./reader-states.mjs";
import { screenerStatesPage } from "./screener-states.mjs";

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium, webkit } = require_("@playwright/test") as typeof import("@playwright/test");

const ORIGIN = "http://ohbox.states.invalid";
let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
let html = "";

beforeAll(async () => {
  const states = (await import("./ohbox-states.mjs")) as { ohboxStatesPage: () => Promise<string> };
  html = await states.ohboxStatesPage();
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

async function atRest(query: string) {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
  );
  await page.goto(`${ORIGIN}/?${query}`);
  await page.waitForSelector(".oh-row[data-listing][data-id]", { timeout: 15_000 }).catch(() => undefined);
  await page.waitForTimeout(1_000);
  const read = await page.evaluate(async () => {
    const scroller = document.querySelector(".ob-scroll");
    if (!scroller) return { rows: 0, squares: 0, mutations: -1 };
    let mutations = 0;
    const watch = new MutationObserver((list) => {
      mutations += list.length;
    });
    watch.observe(scroller, { subtree: true, childList: true, attributes: true });
    await new Promise((r) => setTimeout(r, 1_000));
    watch.disconnect();
    return {
      rows: scroller.querySelectorAll(".oh-row[data-listing][data-id]").length,
      squares: scroller.querySelectorAll(".oh-readsquares").length,
      mutations,
    };
  });
  await page.close();
  return { ...read, errors };
}

describe("the Ohbox's list window in a real browser", () => {
  it("the registered default state draws its rows and comes to rest", async () => {
    const read = await atRest("open=none&screen=ohbox");
    expect(read.errors).toEqual([]);
    expect(read.rows).toBeGreaterThan(5);
    expect(read.squares, "no conversation drew its squares").toBeGreaterThan(0);
    expect(read.mutations, "the list kept changing at rest").toBe(0);
  }, 60_000);

  it("four hundred more rows, every fifth a conversation: drawn, and at rest", async () => {
    const read = await atRest("open=none&screen=ohbox&many=400");
    expect(read.errors).toEqual([]);
    expect(read.rows).toBeGreaterThan(5);
    expect(read.rows, "the window drew every row").toBeLessThan(200);
    expect(read.mutations, "the list kept changing at rest").toBe(0);
  }, 60_000);
});

it("checks for new mail from phone Ohbox actions while a Restore draft notice stands", async () => {
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(`${ORIGIN}/?open=none&device=phone&recovery`);
    await page.getByRole("button", { name: "Restore draft" }).waitFor();
    await page.getByRole("button", { name: "Ohbox actions" }).tap();
    const pull = page.getByRole("menuitem", { name: "Pull new mail" });
    await pull.tap({ position: { x: 45, y: 20 }, timeout: 2000 });
    expect(await page.locator("body").getAttribute("data-mail-check")).toBe("started");
    expect(await page.getByRole("button", { name: "Restore draft" }).isVisible()).toBe(true);
  } finally {
    await page.close();
  }
}, 15_000);

it.each([
  { device: "desktop", viewport: { width: 1440, height: 1000 }, hasTouch: false },
  { device: "phone", viewport: { width: 390, height: 844 }, hasTouch: true },
])(
  "keeps a second Mark all read press off the list or dock on $device",
  async ({ device, viewport, hasTouch }) => {
    const page = await browser.newPage({ viewport, hasTouch });
    try {
      await page.route(`${ORIGIN}/**`, (route) =>
        route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
      );
      await page.goto(`${ORIGIN}/?open=none&device=${device}`);
      const inMenu = device === "phone";
      if (inMenu) await page.getByRole("button", { name: "Ohbox actions" }).click();
      const markAll = page.getByRole(inMenu ? "menuitem" : "button", { name: /^Mark all/ });
      await markAll.waitFor();
      const row = (await markAll.boundingBox())!;
      const x = row.x + row.width / 2;
      const y = row.y + row.height / 2;

      await page.evaluate(() => {
        let arrived = 0;
        document.addEventListener("click", () => (document.body.dataset.presses = String(++arrived)));
      });
      const arrived = () => page.locator("body").getAttribute("data-presses");
      const press = () => (hasTouch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
      await press();
      if (inMenu) await markAll.waitFor({ state: "hidden" });
      await page.waitForTimeout(120);
      await press();
      expect(await arrived(), "the second press reached something").toBe("1");

      await press();
      expect(await arrived()).toBe("2");
    } finally {
      await page.close();
    }
  },
  15_000,
);

it.each([
  { device: "desktop", viewport: { width: 1440, height: 1000 }, hasTouch: false },
  { device: "phone", viewport: { width: 390, height: 844 }, hasTouch: true },
])(
  "keeps the next Trash action reachable with Undo in $device Ohbox",
  async ({ device, viewport, hasTouch }) => {
    const page = await browser!.newPage({ viewport, hasTouch, reducedMotion: "reduce" });
    try {
      await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?open=none&show=pick&device=${device}&undo`);
      const undo = page.getByRole("button", { name: "Undo", exact: true });
      await undo.waitFor();
      const more = page
        .getByRole("toolbar", { name: "Selection" })
        .getByRole("button", { name: "More", exact: true });
      const press = (control: typeof more) =>
        hasTouch ? control.tap({ timeout: 2000 }) : control.click({ timeout: 2000 });
      await press(more);
      const nextAction = page.getByRole("menuitem", { name: "Delete", exact: true });
      await nextAction.waitFor({ timeout: 2000 });
      if (!hasTouch) {
        expect(await page.locator("body").getAttribute("data-undone")).toBeNull();
        return;
      }
      await press(nextAction);
      await press(page.getByRole("menuitem", { name: "Move", exact: true }));
      expect(await page.locator("body").getAttribute("data-bulk-action")).toBe("delete");
      expect(await page.locator("body").getAttribute("data-undone")).toBeNull();
      expect(await undo.isVisible()).toBe(true);
    } finally {
      await page.close();
    }
  },
  15_000,
);

it("accepts a reminder date while the previous reminder offers Undo on a phone", async () => {
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await page.clock.setFixedTime(new Date(2026, 10, 28, 12));
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?open=ben-kiln&device=phone&undo`);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    await undo.waitFor();
    await page.getByRole("toolbar").getByRole("button", { name: "More", exact: true }).tap({ timeout: 3000 });
    await page.getByRole("menuitem", { name: "Resurface", exact: true }).tap({ timeout: 2000 });
    await page.getByRole("menuitem", { name: "Pick a date", exact: true }).tap({ timeout: 2000 });
    const picker = page.getByRole("menu", { name: "Pick a date" });
    await picker.getByRole("button", { name: "Next month" }).tap({ timeout: 2000 });
    await picker.getByRole("button").filter({ hasText: /^15$/ }).tap({ timeout: 2000 });
    await picker.waitFor({ state: "hidden", timeout: 2000 });
    expect(await page.locator("body").getAttribute("data-undone")).toBeNull();
  } finally {
    await page.close();
  }
}, 15_000);

async function visitWithNotice(fixture: string, query: string, phone = false, height = phone ? 844 : 1000) {
  const origin = "https://menu-notice.states.invalid";
  const page = await browser!.newPage({
    viewport: { width: phone ? 390 : 1440, height },
    hasTouch: phone,
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(3000);
  await page.route(`${origin}/**`, (route) => route.fulfill({ contentType: "text/html", body: fixture }));
  await page.goto(`${origin}/?${query}&device=${phone ? "phone" : "desktop"}`);
  return page;
}

const restore = (page: Page) => page.getByRole("button", { name: "Restore draft", exact: true });
const selectionMore = (page: Page) =>
  page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "More", exact: true });
const menuItem = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
const tap = (control: Locator) => control.tap({ position: { x: 45, y: 20 }, timeout: 2000 });
const click = (control: Locator) => control.click({ position: { x: 45, y: 20 }, timeout: 2000 });

it.each([
  ["paper", 320],
  ["paper", 420],
  ["mono", 320],
  ["mono", 420],
])(
  "opens the desktop selection menu without jumping to the top (%s, %i)",
  async (face, width) => {
    const page = await visitWithNotice(
      html,
      `open=none&screen=ohbox&many=400&show=pick&face=${face}`,
      false,
      1000,
    );
    try {
      await page.evaluate(
        (width) => document.documentElement.style.setProperty("--split-user", `${width}px 1fr`),
        width,
      );
      const list = page.locator(".ob-scroll");
      await page.locator(".ob-scroll .oh-row[data-listing][data-id]").first().waitFor({ state: "attached" });
      await list.evaluate((node) => {
        node.scrollTop = 1600;
      });
      await page.getByRole("button", { name: "Back to top", exact: true }).waitFor();
      const offset = await list.evaluate((node) => node.scrollTop);
      expect(offset).toBeGreaterThan(0);

      const more = (await selectionMore(page).boundingBox())!;
      await page.mouse.click(more.x + more.width / 2, more.y + more.height / 2);
      expect(await list.evaluate((node) => node.scrollTop)).toBe(offset);
      await menuItem(page, "Delete").waitFor();
    } finally {
      await page.close();
    }
  },
  15_000,
);

describe("mail menus alongside a notice", () => {
  let screener: string;
  let news: string;

  beforeAll(async () => {
    [screener, news] = await Promise.all([
      screenerStatesPage(),
      readerStatesPage("packages/app/test/states/streams-page.tsx"),
    ]);
  }, 120_000);

  phoneOverlayCases(() => ({ browser: browser!, ohbox: html, streams: news }));

  it("opens the selected letters' Trash confirmation while a draft is recoverable", async () => {
    const page = await visitWithNotice(html, "open=none&show=pick&recovery");
    try {
      await restore(page).waitFor();
      await selectionMore(page).click();
      await click(menuItem(page, "Delete"));
      await page.getByRole("dialog", { name: /to Trash/ }).waitFor({ timeout: 2000 });
      await click(menuItem(page, "Cancel"));
      await restore(page).click({ trial: true, timeout: 2000 });
    } finally {
      await page.close();
    }
  }, 15_000);

  it.each([
    { notice: "Restore draft", fixture: "recovery", height: 844 },
    { notice: "Restore draft", fixture: "recovery", height: 710 },
    { notice: "Undo", fixture: "undo", height: 844 },
  ])(
    "opens phone Screening while $notice is offered at height $height",
    async ({ notice, fixture, height }) => {
      const page = await visitWithNotice(html, `open=none&show=pick&${fixture}`, true, height);
      try {
        const report = page.getByRole("button", { name: notice, exact: true });
        await report.waitFor();
        await selectionMore(page).tap();
        await tap(menuItem(page, "Screening"));
        await page.getByRole("dialog", { name: "Screen to" }).waitFor({ timeout: 2000 });
        await page.keyboard.press("Escape");
        await report.tap({ trial: true, timeout: 2000 });
        expect(await page.locator("body").getAttribute("data-undone")).toBeNull();
      } finally {
        await page.close();
      }
    },
    15_000,
  );

  it("opens the phone sender's Screen out confirmation while a draft is recoverable", async () => {
    const page = await visitWithNotice(screener, "open=scr-paperbird&recovery", true);
    try {
      await restore(page).waitFor();
      await page.getByRole("button", { name: "Choose where this sender's mail goes" }).tap();
      await tap(page.getByRole("menuitemradio", { name: /^Screen out/ }));
      await page.getByRole("dialog", { name: "Screen out and unsubscribe" }).waitFor({ timeout: 2000 });
    } finally {
      await page.close();
    }
  }, 15_000);

  it("opens the desktop Screen out confirmation for selected senders while a draft is recoverable", async () => {
    const page = await visitWithNotice(screener, "open=none&recovery&zoom=1.25");
    try {
      await restore(page).waitFor();
      await page.evaluate(() => document.documentElement.style.setProperty("--split-user", "320px 1fr"));
      const select = page.getByRole("button", { name: "Select the sender" });
      await select.nth(0).click();
      await select.nth(1).click();
      await page.getByRole("button", { name: /2 selected/ }).waitFor();
      /* Every place stands on the bar however narrow the list is: the last ones as their sign alone. */
      await page
        .getByRole("toolbar", { name: "Selection" })
        .getByRole("button", { name: "Screen out" })
        .click({ timeout: 2000 });
      await page.getByRole("dialog", { name: "Screen out 2 senders?" }).waitFor({ timeout: 2000 });
    } finally {
      await page.close();
    }
  }, 15_000);

  it("accepts Receipts from the phone News reader's Move menu while a draft is recoverable", async () => {
    const page = await visitWithNotice(news, "place=news&body=short&recovery", true);
    try {
      await restore(page).waitFor();
      await page.getByRole("heading", { name: "Issue 0", exact: true }).tap();
      await page
        .getByRole("toolbar", { name: "Actions", exact: true })
        .getByRole("button", { name: "More", exact: true })
        .tap();
      await tap(menuItem(page, "Move"));
      const receipts = menuItem(page, "Receipts");
      const row = await receipts.boundingBox();
      expect(row).not.toBeNull();
      expect(await restore(page).isVisible()).toBe(true);
      await receipts.tap({ position: { x: row!.width * 0.27, y: row!.height / 2 }, timeout: 2000 });
      await page.getByRole("menu", { name: "Move" }).waitFor({ state: "hidden", timeout: 2000 });
      await page
        .getByRole("status", { name: /Receipts/ })
        .getByRole("button", { name: "Undo" })
        .waitFor();
    } finally {
      await page.close();
    }
  }, 15_000);
});

describe("a long conversation's row in a real browser", () => {
  it("stands a run of its squares inside the row: the time drawn, the squares in the row, most of the sender kept", async () => {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(`${ORIGIN}/?open=none&screen=ohbox&long=40`);
    await page.waitForSelector('.oh-row[data-listing][data-id="long-newest"]', { timeout: 15_000 });
    await page.waitForTimeout(500);
    const read = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>('.oh-row[data-listing][data-id="long-newest"]')!;
      const box = row.getBoundingClientRect();
      const squares = row.querySelector<HTMLElement>('[role="group"]')!.getBoundingClientRect();
      const when = row.querySelector("time");
      const whenBox = when?.getBoundingClientRect() ?? null;
      const who = row.querySelector<HTMLElement>("b");
      return {
        rowRight: box.right,
        squaresRight: squares.right,
        whenShown: whenBox !== null && whenBox.width > 0 && whenBox.right <= box.right + 0.5,
        /* A long name may end in an ellipsis in a narrow column; the squares never take it down to a few letters. */
        whoKept: who === null ? 0 : who.clientWidth / Math.max(1, who.scrollWidth),
        hidden: row.querySelector('[role="group"]')?.textContent ?? "",
      };
    });
    await page.close();
    expect(read.squaresRight, "the squares run out of the row").toBeLessThanOrEqual(read.rowRight + 0.5);
    expect(read.whenShown, "the time is not drawn").toBe(true);
    expect(read.whoKept, "the squares took the sender's room").toBeGreaterThan(0.6);
    expect(read.hidden, "the run does not say how many it hides").toMatch(/\+\d+/);
  }, 60_000);
});

it("keeps an older date on one line beside a conversation's squares", async () => {
  const page = await browser!.newPage({ viewport: { width: 719, height: 781 }, hasTouch: true });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?open=none&screen=ohbox&device=fold&long=40&dated=1`);
    const row = page.getByRole("button", { name: /The studio roof, again/ }).locator("..");
    const date = row.getByText("15 Sept", { exact: false }).or(row.getByText("15 Sep", { exact: true }));
    await date.waitFor();
    const box = (await row.boundingBox())!;
    const stamp = await date.evaluate((el) => {
      const text = el.ownerDocument.createRange();
      text.selectNodeContents(el);
      const rects = Array.from(text.getClientRects()).filter((r) => r.width > 0);
      return {
        left: rects[0]!.left,
        right: rects.at(-1)!.right,
        lines: new Set(rects.map((r) => r.top)).size,
      };
    });
    expect(stamp.lines).toBe(1);
    expect(stamp.left).toBeGreaterThanOrEqual(box.x);
    expect(stamp.right).toBeLessThanOrEqual(box.x + box.width);
  } finally {
    await page.close();
  }
}, 60_000);

it("keeps desktop sender and date sizing at the default and minimum list widths", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?screen=ohbox&open=none&long=40&dated=1`);
    const row = page.getByRole("button", { name: /The studio roof, again/ }).locator("..");
    await row.waitFor();
    for (const width of [400, 320]) {
      await page.evaluate((px) => {
        document.documentElement.style.setProperty("--split-user", `${px}px 1fr`);
      }, width);
      const sizing = await row.evaluate((el) => {
        const who = getComputedStyle(el.querySelector("b")!);
        const stamp = getComputedStyle(el.querySelector("time")!);
        return {
          senderRoom: parseFloat(who.minWidth) / parseFloat(who.fontSize),
          stampRoom: stamp.minInlineSize,
        };
      });
      expect(sizing.senderRoom).toBeCloseTo(3);
      expect(sizing.stampRoom).toBe("auto");
    }
  } finally {
    await page.close();
  }
}, 60_000);

describe("the Ohbox's states page draws both columns", () => {
  async function columns(query: string) {
    const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.route(`${ORIGIN}/**`, (route) =>
      route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: html }),
    );
    await page.goto(`${ORIGIN}/?${query}`);
    await page.waitForSelector(".oh-row[data-listing][data-id]", { timeout: 15_000 });
    await page.waitForTimeout(500);
    const reading = page.getByRole("region", { name: "Reading" });
    const read = {
      letter: await reading.getByRole("region", { name: "Open message" }).getByRole("article").count(),
      text: (await reading.textContent()) ?? "",
      errors,
    };
    await page.close();
    return read;
  }

  it("an open letter stands in the reading column, drawn by the reader the host hands", async () => {
    const read = await columns("hold=1&open=ben-kiln&screen=ohbox");
    expect(read.errors).toEqual([]);
    expect(read.letter, "no letter in the reading column").toBeGreaterThan(0);
    expect(read.text).toContain("The new element arrived early and the kiln heats evenly again");
  }, 60_000);

  it("with nothing open the reading column says the list's blank", async () => {
    const read = await columns("open=none&screen=ohbox");
    expect(read.errors).toEqual([]);
    expect(read.letter).toBe(0);
    expect(read.text, "the reading column is empty").toMatch(/unread/i);
  }, 60_000);
});

it.each([
  [600, "paper", "a conversation"],
  [700, "paper", "a conversation"],
  [700, "mono", "a conversation"],
  [1024, "paper", "a conversation"],
  [1024, "mono", "a conversation"],
  [1600, "paper", "a conversation"],
  [1600, "mono", "a conversation"],
  [1024, "paper", "a single letter"],
  [1600, "mono", "a single letter"],
] as const)(
  "keeps the design insets at %i px in %s with %s open",
  async (width, face, scenario) => {
    const page = await browser!.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
    try {
      await page.route("**/*", (route) =>
        new URL(route.request().url()).origin === ORIGIN
          ? route.fulfill({ contentType: "text/html", body: html })
          : route.abort(),
      );
      const thread = scenario === "a conversation";
      const open = thread ? "ben-kiln" : "petra-talk";
      const fold = width < 840;
      const device = fold ? "fold" : "desktop";
      await page.goto(`${ORIGIN}/?screen=ohbox&device=${device}&face=${face}&open=${open}&hold=1`);
      const list = page.getByRole("region", { name: "Messages", exact: true });
      const reader = page.getByRole("region", { name: "Open message", exact: true });
      const squares = reader.getByRole("group", { name: /^\d+ messages,/ });
      const letter = reader.getByRole("article").first();
      await letter.waitFor({ state: "attached" });
      if (thread) await squares.waitFor();
      await page.evaluate(() => document.fonts.ready);
      expect(await squares.count()).toBe(thread ? 1 : 0);

      const tokens = await reader.evaluate((pane) => {
        const styles = getComputedStyle(pane);
        const px = (name: string) => parseFloat(styles.getPropertyValue(name));
        return {
          edge: px("--edge"),
          gap: px("--gap"),
          gutter: px("--sq-gutter"),
          measure: px("--readw"),
          ring: px("--ringw"),
          inset: px("--sheet-pad"),
        };
      });
      const listBox = (await list.boundingBox())!;
      const readerBox = (await reader.boundingBox())!;
      const letterBox = (await letter.boundingBox())!;
      const side = Math.max(0, (readerBox.width - tokens.measure) / 2 - tokens.ring);

      const listRight = listBox.x + listBox.width;
      expect(readerBox.x - listRight).toBeCloseTo(tokens.gap - tokens.ring);
      expect(letterBox.x - listRight).toBeCloseTo(tokens.gap + side + (thread && !fold ? tokens.gutter : 0));
      // The stable scrollbar sits between the paper and its outer inset, even on a short letter.
      const gutter = await reader.locator("[data-reading-scroll]").evaluate((el) => {
        if (getComputedStyle(el).scrollbarGutter !== "stable")
          throw new Error("Missing stable reader gutter");
        return (el as HTMLElement).offsetWidth - el.clientWidth;
      });
      expect(width - (letterBox.x + letterBox.width) - gutter).toBeCloseTo(tokens.edge + side);
      if (thread && fold) {
        const heading = reader.getByRole("heading", { level: 2 }).first();
        const head = heading.locator("..");
        const headSquares = head.getByRole("group", { name: /^\d+ messages,/ });
        const capsule = (await headSquares.boundingBox())!;
        const bounds = await head.evaluate((node) => {
          const box = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return [
            box.left + parseFloat(style.paddingInlineStart),
            box.right - parseFloat(style.paddingInlineEnd),
          ];
        });
        expect(capsule.x).toBeGreaterThanOrEqual(bounds[0]!);
        expect(capsule.x + capsule.width).toBeCloseTo(bounds[1]!);
        const currentSquare = headSquares
          .getByRole("button")
          .and(headSquares.locator('[aria-current="true"]'));
        await currentSquare.click({ trial: true });
      }
      if (thread && !fold) {
        const squaresBox = (await squares.boundingBox())!;
        expect(squaresBox.width).toBeCloseTo(tokens.gutter - tokens.gap);
        expect(squaresBox.x - listRight).toBeCloseTo(tokens.gap + side);
        expect(letterBox.x - (squaresBox.x + squaresBox.width)).toBeCloseTo(tokens.gap);
        expect(squaresBox.y - listBox.y, "the squares start at the same top inset as the list").toBeCloseTo(
          0,
        );
      }
      const padding = await letter.evaluate((node) => {
        const style = getComputedStyle(node);
        return [parseFloat(style.paddingInlineStart), parseFloat(style.paddingInlineEnd)];
      });
      expect(padding).toEqual([tokens.inset, tokens.inset]);
    } finally {
      await page.close();
    }
  },
  30_000,
);

describe("the way back to the top of the Ohbox on a phone", () => {
  type Box = { left: number; top: number; right: number; bottom: number };
  const meets = (a: Box, b: Box) =>
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

  async function scrolledFar(query: string, width: number, height: number) {
    const page = await browser!.newPage({
      viewport: { width, height },
      hasTouch: true,
      reducedMotion: "reduce",
    });
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?screen=ohbox&device=phone&many=400&${query}`);
    await page.waitForSelector(".ob-scroll .oh-row[data-listing][data-id]", {
      state: "attached",
      timeout: 15_000,
    });
    await page.evaluate(async () => {
      const list = document.querySelector<HTMLElement>(".ob-scroll")!;
      list.scrollTop = 2_000;
      list.dispatchEvent(new Event("scroll"));
      await new Promise((r) => setTimeout(r, 500));
    });
    return page;
  }

  it.each([
    [412, 915],
    [360, 800],
  ])(
    "stands clear of the dock's buttons at %i by %i, above them as in News",
    async (width, height) => {
      const page = await scrolledFar("open=none", width, height);
      try {
        const read = await page.evaluate(() => {
          const box = (el: Element) => {
            const { left, top, right, bottom } = el.getBoundingClientRect();
            return { left, top, right, bottom };
          };
          const jump = document.querySelector(".ob-list > .oh-jumpback[data-on]");
          const dock = document.querySelector(".fr-dockbox");
          return {
            jump: jump ? box(jump) : null,
            dock: dock ? box(dock) : null,
            buttons: dock ? [...dock.querySelectorAll("button, a")].map(box) : [],
          };
        });
        expect(read.jump, "the way back does not stand once the list is far from its top").not.toBeNull();
        expect(read.dock, "the dock does not stand").not.toBeNull();
        for (const button of read.buttons)
          expect(meets(read.jump!, button), "it lies over a dock button").toBe(false);
        expect(read.jump!.bottom, "it does not stand above the dock").toBeLessThanOrEqual(read.dock!.top);
      } finally {
        await page.close();
      }
    },
    60_000,
  );

  it("does not stand over a conversation opened over the list", async () => {
    const page = await scrolledFar("open=ben-kiln", 412, 915);
    try {
      await page.waitForSelector(".fr-list[inert]", { state: "attached", timeout: 15_000 });
      const read = await page.evaluate(() => {
        const jump = document.querySelector<HTMLElement>(".ob-list > .oh-jumpback")!;
        return {
          far: jump.hasAttribute("data-on"),
          seen: jump.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
        };
      });
      expect(read.far, "the list behind is not far from its top").toBe(true);
      expect(read.seen, "the list's way back stands over the conversation").toBe(false);
    } finally {
      await page.close();
    }
  }, 60_000);
});

it("a conversation's row carries its sender's address after the name, as a single letter's row does", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${ORIGIN}/?open=none&screen=ohbox`);
    await page.waitForSelector(".oh-row[data-listing][data-id] .oh-readsquares", { timeout: 15_000 });
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".oh-row[data-listing][data-id]")].map((row) => {
        const address = row.querySelector<HTMLElement>(".oh-row-address");
        return {
          /* A conversation of one voice: a name, not "Giulia, Ben". */
          squares:
            row.querySelector(".oh-readsquares") !== null &&
            !row.querySelector(".oh-row-who")!.textContent!.includes(","),
          address:
            address !== null &&
            address.checkVisibility({ visibilityProperty: true }) &&
            address.clientWidth > 0,
        };
      }),
    );
    const conversations = rows.filter((r) => r.squares);
    expect(conversations.length, "no conversation's row of one voice").toBeGreaterThan(0);
    expect(
      conversations.every((r) => r.address),
      "a conversation's row shows no address",
    ).toBe(true);
  } finally {
    await page.close();
  }
}, 60_000);

// The browser's routing journal uses the secure Web Crypto surface.
const routeOrigin = ORIGIN.replace("http:", "https:");

it.each([1440, 1024, 840, 600, 390, 360])(
  "offers the reader actions within a %i pixel window",
  async (width) => {
    const page = await browser!.newPage({ reducedMotion: "reduce", viewport: { width, height: 880 } });
    try {
      await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
      const device = width < 700 ? "phone" : width <= 1024 ? "fold" : "desktop";
      await page.goto(`${routeOrigin}/?routeSender&routeAll&open=flurina-workshop&device=${device}`);
      const bar = page.locator(".rd-stop [role=toolbar]");
      await bar.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(
        () =>
          document.documentElement.dataset.device ===
          (innerWidth < 700 ? "phone" : innerWidth <= 1024 ? "fold" : "desktop"),
      );
      await bar.evaluate((el) =>
        Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))),
      );
      const bounds = await bar.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      const listHead = page.locator(".ob-head").first();
      if (await listHead.isVisible()) {
        const head = (await listHead.boundingBox())!;
        expect(head.y + head.height).toBeLessThan(bounds!.y);
      }
      const worded = await bar
        .locator("[data-circle]:not([data-short]) .oh-actionpanel-label")
        .allTextContents();
      expect(worded, "the place and Later say their words where they fit").toEqual(
        width === 1440 || width === 600 ? ["Later", expect.stringMatching(/\S/)] : [],
      );
      for (const circle of await bar.locator("[data-short] .oh-actionpanel-circle").all()) {
        const round = (await circle.boundingBox())!;
        expect(round.width, "a circle, never an oval").toBe(round.height);
      }
      const available = await bar.getByRole("button").allTextContents();
      for (const group of ["later", "place", "more"]) {
        const button = bar.locator(group === "more" ? "[data-more]" : `[data-id="${group}"]`);
        await button.focus();
        await button.press("ArrowUp");
        const menu = page.getByRole("menu");
        await menu.waitFor();
        await menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished.catch(() => {}))));
        const box = (await menu.boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        const openBounds = (await bar.boundingBox())!;
        expect(Math.abs(box.y + box.height - (openBounds.y - 8))).toBeLessThan(2);
        available.push(
          ...(await menu.getByRole("menuitem").allTextContents()),
          ...(await menu.getByRole("menuitemradio").allTextContents()),
        );
        if (device === "phone") {
          expect(Math.abs(box.width - openBounds.width)).toBeLessThan(2);
          expect(Math.abs(box.x - openBounds.x), `${group} stands over the bar`).toBeLessThan(2);
          const close = bar.getByRole("button", { name: "Close", exact: true });
          const circle = await close.boundingBox();
          if (worded.length === 0 || group === "more") expect(circle?.width).toBe(36);
          else expect(await close.locator(".oh-actionpanel-label").isVisible(), "its word stays").toBe(true);
          expect(circle?.height).toBe(worded.length === 0 || group === "more" ? 36 : openBounds.height - 12);
          expect((await menu.locator("button").first().boundingBox())?.height).toBe(56);
        }
        await page.keyboard.press("Escape");
        expect(await button.evaluate((el) => el === document.activeElement)).toBe(true);
      }
      for (const verb of [
        "Reply",
        "Reply all",
        "Forward",
        "Mark unread",
        "Later",
        "Park",
        "Resurface",
        "Ohbox",
        "News",
        "Receipts",
        "Screen out",
        "Screening for",
        "Tag",
        "Move",
        "Delete",
      ])
        expect(
          available.some((label) => label.includes(verb)),
          verb,
        ).toBe(true);
    } finally {
      await page.close();
    }
  },
  25000,
);

it("shows the other three places as circles on hover", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    await page.route(`${routeOrigin}/**`, (r) => r.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${routeOrigin}/?routeSender&open=flurina-workshop`);
    const row = page.locator('.oh-row[data-id="flurina-workshop"]');
    await row.hover();
    const circles = row.locator("..").locator("[data-place-verb]");
    expect(await circles.count()).toBe(3);
    for (const button of await circles.all()) {
      const box = (await button.boundingBox())!;
      expect(box.width).toBe(28);
      expect(box.height).toBe(28);
      expect(
        await button.evaluate((el) => parseFloat(getComputedStyle(el).borderRadius)),
      ).toBeGreaterThanOrEqual(13);
    }
    // The sender's three in their order, and apart from them at the end the letter's own circle.
    expect(await circles.evaluateAll((all) => all.map((b) => b.getAttribute("data-shortcut-hint")))).toEqual([
      "s c",
      "s r",
      "s n",
    ]);
    const turn = row.locator("..").locator("button[data-turn]");
    const last = (await circles.last().boundingBox())!;
    const own = (await turn.boundingBox())!;
    expect(own.x - last.x - last.width).toBeGreaterThanOrEqual(12);
    // Line one keeps its time, and the subject ends before the buttons.
    const time = (await row.locator(".oh-row-when").boundingBox())!;
    expect(time.y + time.height).toBeLessThanOrEqual(own.y + 1);
    const second = (await row.locator(".oh-row-second").boundingBox())!;
    expect(second.x + second.width).toBeLessThanOrEqual((await circles.first().boundingBox())!.x);
  } finally {
    await page.close();
  }
});

it("opens the four-place tray on a long swipe and restores the reader from its plain back button", async () => {
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await page.route(`${routeOrigin}/**`, (r) => r.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${routeOrigin}/?routeSender&device=phone&open=flurina-workshop`);
    const back = page.getByRole("button", { name: "Ohbox", exact: true }).filter({ visible: true }).last();
    expect(await back.evaluate((el) => getComputedStyle(el).boxShadow)).toBe("none");
    await back.tap();
    const row = page.locator('.oh-row[data-id="flurina-workshop"]');
    await row.waitFor();
    await row.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    const pointer = (type: string, dx: number) =>
      row.dispatchEvent(type, {
        pointerType: "touch",
        pointerId: 9,
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: 70 + dx,
        clientY: 220,
      });
    await pointer("pointerdown", 0);
    await pointer("pointermove", 168);
    await pointer("pointerup", 168);
    const tray = page.getByRole("group", { name: "Choose a place" });
    await tray.waitFor();
    expect(await tray.getByRole("button").allTextContents()).toEqual([
      "Ohbox",
      "Receipts",
      "News",
      "Screen out",
      "More",
    ]);
    await tray.getByRole("button", { name: "News", exact: true }).tap({ timeout: 3500 });
    await page.getByRole("button", { name: /Undo/ }).waitFor({ timeout: 4000 });
    expect(await tray.count()).toBe(0);
  } finally {
    await page.close();
  }
}, 30000);

it("routes to the next letter in the dark reader and Undo restores the first", async () => {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  try {
    await page.route(`${routeOrigin}/**`, (r) => r.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${routeOrigin}/?routeSender&open=flurina-workshop&scheme=dark`);
    const place = page.locator('.rd-stop button[data-id="place"]');
    const title = await place.getAttribute("aria-label");
    /* The place's colour eases (a background transition that reduced motion keeps), and a loaded runner can read
       it before a frame has moved it. So each colour is read once its transition has ended: at rest, then open. */
    const settled = (el: Element) =>
      Promise.all(el.getAnimations().map((a) => a.finished.catch(() => undefined))).then(
        () => getComputedStyle(el).backgroundColor,
      );
    const rest = await place.evaluate(settled);
    await place.press("ArrowUp");
    expect(await place.evaluate(settled)).not.toBe(rest);
    await page.keyboard.press("r");
    await page.waitForFunction(
      (name) => {
        const button = document.querySelector('.rd-stop button[data-id="place"]');
        return button && button.getAttribute("aria-label") !== name;
      },
      title,
      { timeout: 4000 },
    );
    await page.keyboard.press("z");
    await page.waitForFunction(
      (name) =>
        document.querySelector('.rd-stop button[data-id="place"]')?.getAttribute("aria-label") === name,
      title,
      { timeout: 4000 },
    );
  } finally {
    await page.close();
  }
});

it("opens the sender sheet by holding the place on the phone", async () => {
  const page = await browser!.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  try {
    await page.route(`${routeOrigin}/**`, (r) => r.fulfill({ contentType: "text/html", body: html }));
    await page.goto(`${routeOrigin}/?routeSender&open=flurina-workshop&device=phone`);
    const place = page.locator('.rd-stop button[data-id="place"]');
    await place.dispatchEvent("pointerdown", { pointerType: "touch", button: 0 });
    await page.getByRole("dialog").waitFor({ timeout: 2500 });
    await place.dispatchEvent("pointerup", { pointerType: "touch", button: 0 });
    expect(await page.getByRole("menu").count()).toBe(0);
  } finally {
    await page.close();
  }
});

it.each(["later", "place"])(
  "a tap on a tablet opens the %s popover and keeps it open",
  async (group) => {
    const page = await browser!.newPage({ viewport: { width: 1024, height: 768 }, hasTouch: true });
    try {
      await page.route(`${routeOrigin}/**`, (r) => r.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${routeOrigin}/?routeSender&open=flurina-workshop`);
      const trigger = page.locator(`.rd-stop button[data-id="${group}"]`);
      await trigger.tap();
      await page.waitForTimeout(300);
      expect(await page.getByRole("menu").count()).toBe(1);
    } finally {
      await page.close();
    }
  },
  20000,
);

for (const engine of [chromium, webkit]) {
  it.each([390, 1280])(
    `returns from the sender sheet in ${engine.name()} at %i pixels`,
    async (width) => {
      const phone = width === 390;
      const browser = await engine.launch();
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        hasTouch: true,
        reducedMotion: "reduce",
      });
      page.setDefaultTimeout(4000);
      try {
        await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
        await page.goto(
          `https://ohbox.invalid/?browserHistory&routeSender&open=none&device=${phone ? "phone" : "desktop"}#/ohbox`,
        );
        const sender = page.locator(".oh-row-who").first();
        const screen = async () => {
          await sender.click({ button: "right" });
          await menuItem(page, "Screening").tap();
        };
        await sender.waitFor();
        const dialog = page.getByRole("dialog");
        for (const prior of ["#/ohbox", "#/history"]) {
          await page.evaluate((previous) => {
            history.replaceState({ previous: true }, "", previous);
            history.pushState({ list: true }, "", "#/ohbox");
          }, prior);
          await screen();
          await dialog.waitFor();
          if (phone) {
            await page.goBack();
            await expect.poll(() => dialog.isVisible()).toBe(false);
            expect(await page.evaluate(() => history.state?.list)).toBe(true);
            expect(
              await sender.evaluate((el) => el.closest(".oh-row")!.contains(document.activeElement)),
            ).toBe(true);
            await screen();
            await dialog.waitFor();
          }
          await page.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          expect(await page.evaluate(() => history.state?.list)).toBe(true);
          // Closed by hand, the sheet leaves its entry: one press still goes past it, to the page before.
          await page.goBack();
          await expect.poll(() => page.evaluate(() => history.state?.previous)).toBe(true);
        }
      } finally {
        await browser.close();
      }
    },
    30000,
  );
  it(`ends a menu, then the chosen letters, then leaves on Back in ${engine.name()}`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
      page.setDefaultTimeout(4000);
      await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto("https://ohbox.invalid/?browserHistory&open=none&device=phone&pick-selection#/history");
      await page.evaluate(() => (location.hash = "#/ohbox"));
      const picked = page.locator(".oh-row[data-picked]");
      await page.locator(".oh-row-slot > .oh-selection-circle").first().tap();
      await picked.waitFor();
      const bar = page.getByRole("toolbar", { name: "Selection" });
      await bar.getByRole("button", { name: "More", exact: true }).tap();
      const menu = page.getByRole("menu");
      await menu.waitFor();
      // The menu's own entry is made just after its first paint, sooner than a finger.
      await expect.poll(() => page.evaluate(() => history.state?.ohmailLayer)).toBe(2);
      await page.goBack();
      await menu.waitFor({ state: "hidden" });
      expect(await picked.count()).toBe(1);
      await page.goBack();
      await picked.waitFor({ state: "hidden" });
      expect(await page.evaluate(() => location.hash)).toBe("#/ohbox");
      await page.goBack();
      await expect.poll(() => page.evaluate(() => location.hash)).toBe("#/history");
    } finally {
      await browser.close();
    }
  }, 30000);
  it(`paints a phone screen of letters before mounting the rest in ${engine.name()}`, async () => {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
      await page.addInitScript(() => {
        function sample() {
          const rows = document.querySelectorAll(".oh-row");
          if (!rows.length) return requestAnimationFrame(sample);
          document.body.dataset.firstRows = String(rows.length);
          document.body.dataset.covered = String(
            rows[rows.length - 1]!.getBoundingClientRect().bottom >= innerHeight,
          );
        }
        requestAnimationFrame(sample);
      });
      await page.route("**/*", (route) => route.fulfill({ contentType: "text/html", body: html }));
      await page.goto(`${ORIGIN}/?open=none&device=phone`);
      await page.locator("body[data-first-rows]").waitFor();
      const initial = Number(await page.locator("body").getAttribute("data-first-rows"));
      expect(await page.locator("body").getAttribute("data-covered")).toBe("true");
      await page.locator(".oh-row").nth(initial).waitFor({ state: "attached", timeout: 3000 });
      await page.getByRole("button", { name: "Ohbox actions" }).tap();
      await page.getByRole("menuitem", { name: "Pull new mail" }).waitFor();
    } finally {
      await browser.close();
    }
  }, 30000);
}

it("fits the offline refresh notice and its icon on a phone", async () => {
  const page = await browser!.newPage({ hasTouch: true });
  try {
    await page.route(`${ORIGIN}/**`, (route) => route.fulfill({ contentType: "text/html", body: html }));
    for (const lang of ["de", "en"])
      for (const width of [390, 344]) {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(`${ORIGIN}/?open=none&device=phone&show=offline&lang=${lang}`);
        const button = page.locator(".tc-pull-notice button");
        await button.waitFor();
        await page.evaluate(() => document.fonts.ready);
        expect((await button.innerText()).length).toBeGreaterThan(25);
        const fits = await button.evaluate((el) => {
          const strip = el.parentElement!.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(el);
          return [
            el.getBoundingClientRect(),
            el.querySelector("svg")!.getBoundingClientRect(),
            ...range.getClientRects(),
          ].every(
            (r) =>
              r.left >= strip.left - 0.5 &&
              r.right <= strip.right + 0.5 &&
              r.top >= strip.top - 0.5 &&
              r.bottom <= strip.bottom + 0.5,
          );
        });
        expect.soft(fits, `${lang} at ${width}`).toBe(true);
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(40);
      }
  } finally {
    await page.close();
  }
}, 30000);
