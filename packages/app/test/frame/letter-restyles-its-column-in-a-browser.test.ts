/**
 * A LETTER DRAWN RESTYLES ITS COLUMN, NOT THE FRAME. Under every sheet the product page loads, a frame with a long
 * list beside the reading column is laid out in Chromium, and the browser's own record says how many elements each
 * step had restyled: a letter put in the reading column, the keys moved to the next row, the open mark moved to it.
 * A `:has()` whose answer is read below the element it sits on made each of them restyle the whole frame, the list's
 * every row included, before the step could be painted.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, pageOf } from "../support/browser-page.js";
import { ROOMS } from "../support/fake-window.js";

const ROWS = 300;
/** The web app loads the calendar's rules in mail too: none of them may ask below the mail's frame. */
const CALENDAR = "packages/app/src/calendar/placement.css";

function row(i: number): string {
  return (
    `<div class="oh-row-slot"><div class="oh-row" role="button" tabindex="0" data-id="r${i}">` +
    `<span class="oh-row-first"><b class="oh-row-who">Sender ${i}</b><time class="oh-row-when">08:4${i % 10}</time></span>` +
    `<span class="oh-row-second">The subject of letter ${i}</span></div>` +
    `<div class="oh-row-quick"><span class="oh-row-quick-fade"></span><button type="button" class="oh-row-verb">Done</button></div></div>`
  );
}

const frame = {
  root: 'data-device="desktop" data-product="mail"',
  html:
    `<div class="oh-root fr-root"><div class="fr-frame" data-rail="words" data-size="large">` +
    `<div class="fr-columns" data-columns="2"><main class="fr-main">` +
    `<section class="fr-list"><div class="oh-rows" role="list">${Array.from({ length: ROWS }, (_, i) => row(i)).join("")}</div></section>` +
    `<section class="fr-reading"><div class="rd-column"></div></section>` +
    `</main></div><div class="fr-report"></div></div></div>`,
};

type Browser = Awaited<ReturnType<typeof chromium.launch>>;
let browser: Browser | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  args?: { elementCount?: number };
}

/** The elements each step restyled, the most of any one style pass the step forced. */
async function restyled(): Promise<{ total: number; letter: number; keys: number; open: number }> {
  const page = await browser!.newPage({
    viewport: { width: ROOMS.desktop.width, height: ROOMS.desktop.height },
  });
  try {
    await page.setContent(pageOf(frame, "", [CALENDAR]));
    /* A key pressed first, so the row the keys are moved to is focused as by the keys. */
    await page.keyboard.press("Shift");
    await page.evaluate(() => {
      document.querySelector<HTMLElement>('[data-id="r3"]')!.focus();
      document.body.offsetHeight;
    });
    const total = await page.evaluate(() => document.querySelectorAll("*").length);
    const steps = {
      letter: () => {
        const letter = document.createElement("article");
        letter.className = "rd-letter";
        letter.setAttribute("aria-current", "true");
        letter.innerHTML = `<div data-read-body=""><div class="mb" data-look="reader"><p class="msg-p">Hello,</p><p class="msg-p">The figures are below.</p></div></div>`;
        document.querySelector(".rd-column")!.append(letter);
        document.body.offsetHeight;
      },
      keys: () => {
        document.querySelector<HTMLElement>('[data-id="r4"]')!.focus();
        document.body.offsetHeight;
      },
      open: () => {
        for (const id of ["r3", "r4"]) {
          const it = document.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
          it.toggleAttribute("data-open", id === "r4");
          it.parentElement!.toggleAttribute("data-open", id === "r4");
        }
        document.body.offsetHeight;
      },
    };
    const seen = { total, letter: 0, keys: 0, open: 0 };
    for (const step of ["letter", "keys", "open"] as const) {
      await browser!.startTracing(page, { categories: ["devtools.timeline"] });
      await page.evaluate(`(${steps[step].toString()})()`);
      const events = (JSON.parse((await browser!.stopTracing()).toString()) as { traceEvents: TraceEvent[] })
        .traceEvents;
      seen[step] = Math.max(
        0,
        ...events.filter((e) => e.name === "UpdateLayoutTree").map((e) => e.args?.elementCount ?? 0),
      );
    }
    return seen;
  } finally {
    await page.close();
  }
}

/**
 * On a phone the dock and the report stand at the frame's foot over the list. Their own box drawn anew, as when a
 * product's dock takes the place of another's or a report with an undo takes the place of another's, restyles that box:
 * the frame says it holds the dock by its own attribute, and the report's height is handed over only while it acts.
 */
const phone = {
  root: 'data-device="phone" data-product="mail" data-touch="1"',
  html:
    `<div class="oh-root fr-root"><div class="fr-frame" data-rail="dock" data-size="compact" data-docked="">` +
    `<div class="fr-noticebar"></div><div class="fr-columns" data-columns="1"><main class="fr-main">` +
    `<section class="fr-list"><div class="ob-scroll" data-phone=""><div class="oh-rows" role="list">` +
    `${Array.from({ length: ROWS }, (_, i) => row(i)).join("")}</div></div></section></main></div>` +
    `<div class="fr-dockbox"><nav class="oh-dock"><button type="button">Ohbox</button></nav></div>` +
    `<div class="fr-report"><div class="oh-report"><span>Archived</span><button type="button" data-report-action="">Undo</button></div></div>` +
    `</div></div>`,
};

/** The elements the foot's steps restyled on a phone, the most of any one style pass each forced. */
async function footRestyled(): Promise<{ total: number; dock: number; report: number }> {
  const page = await browser!.newPage({
    viewport: { width: ROOMS.phone.width, height: ROOMS.phone.height },
  });
  try {
    await page.setContent(pageOf(phone, "", ["packages/app/src/frame/foot.css", CALENDAR]));
    const total = await page.evaluate(() => document.querySelectorAll("*").length);
    const steps = {
      dock: () => {
        const box = document.querySelector(".fr-dockbox")!;
        box.replaceWith(box.cloneNode(true));
        document.body.offsetHeight;
      },
      report: () => {
        const report = document.querySelector(".fr-report > .oh-report")!;
        report.replaceWith(report.cloneNode(true));
        document.body.offsetHeight;
      },
    };
    const seen = { total, dock: 0, report: 0 };
    for (const step of ["dock", "report"] as const) {
      await page.evaluate(() => document.body.offsetHeight);
      await browser!.startTracing(page, { categories: ["devtools.timeline"] });
      await page.evaluate(`(${steps[step].toString()})()`);
      const events = (JSON.parse((await browser!.stopTracing()).toString()) as { traceEvents: TraceEvent[] })
        .traceEvents;
      seen[step] = Math.max(
        0,
        ...events.filter((e) => e.name === "UpdateLayoutTree").map((e) => e.args?.elementCount ?? 0),
      );
    }
    return seen;
  } finally {
    await page.close();
  }
}

describe("the foot of a phone's frame restyles its own box, not the frame", () => {
  it("the dock and a report each drawn anew restyle a few elements of the hundreds drawn", async () => {
    const seen = await footRestyled();
    expect(seen.total).toBeGreaterThan(ROWS * 4);
    const few = (n: number) => (n < 60 ? "few" : `${n} elements`);
    expect({ dock: few(seen.dock), report: few(seen.report) }).toEqual({ dock: "few", report: "few" });
  }, 120_000);
});

describe("a letter drawn restyles its column, not the frame", () => {
  it("a letter, a step of the keys and the open mark each restyle a few elements of the hundreds drawn", async () => {
    const seen = await restyled();
    expect(seen.total).toBeGreaterThan(ROWS * 6);
    /* The letter's own elements and the column it stands in; the row the keys left, the row they reached, and
       what is drawn of each. */
    const few = (n: number) => (n < 60 ? "few" : `${n} elements`);
    expect({ letter: few(seen.letter), keys: few(seen.keys), open: few(seen.open) }).toEqual({
      letter: "few",
      keys: "few",
      open: "few",
    });
  }, 120_000);
});

it.each([
  ['data-device="fold"', ':root[data-device="fold"] .fr-root'],
  ['data-device="fold" data-fold="book"', ':root[data-fold="book"][data-device] .fr-root'],
])(
  "gives two-column tablets a list width even when the WebView lacks CSS round in %s",
  async (root, selector) => {
    const page = await browser!.newPage({ viewport: { width: 800, height: 1280 } });
    try {
      const tablet = { ...frame, root: root + ' data-product="mail"' };
      await page.setContent(
        pageOf(tablet, ":root { --fold-at: 400px; --fold-band: 0px; --fold-floor: 300px; }", [
          "packages/app/src/frame/foot.css",
        ]),
      );
      const width = await page.evaluate((selector) => {
        const sheet = document.styleSheets[0]!;
        // An unsupported function in a custom property invalidates the grid at substitution.
        for (const rule of Array.from(sheet.cssRules).reverse()) {
          if (rule instanceof CSSSupportsRule && rule.conditionText.includes("round("))
            sheet.deleteRule(Array.from(sheet.cssRules).indexOf(rule));
        }
        const rules = Array.from(sheet.cssRules).filter(
          (rule): rule is CSSStyleRule => rule instanceof CSSStyleRule && rule.selectorText === selector,
        );
        return rules
          .map((rule) => rule.style.getPropertyValue("--fr-listw"))
          .filter(Boolean)
          .at(-1);
      }, selector);
      expect(width).toBeTruthy();
      expect(width).not.toContain("round(");
      const tracks = await page
        .locator(".fr-main")
        .evaluate((element) => getComputedStyle(element).gridTemplateColumns);
      expect(tracks.split(" ")).toHaveLength(2);
    } finally {
      await page.close();
    }
  },
);

it("Mono leaves the full list scrollbar clickable beside a stream", async () => {
  const page = await browser!.newPage({ viewport: { width: 1100, height: 760 } });
  try {
    const html = frame.html
      .replace('<div class="oh-rows"', '<div class="pl-list"><div class="pl-scroll"><div class="oh-rows"')
      .replace("</section>", "</div></div></section>")
      .replace(
        '<div class="rd-column"></div>',
        '<div class="oh-sheet" data-kind="reading"><div class="oh-sheet-body"><div class="oh-sheet-gutter"></div><div class="oh-sheet-scroll"><div data-stream-window="news"></div></div></div></div>',
      );
    await page.setContent(
      pageOf({ root: frame.root, html }, "", ["packages/app/src/place-list/place-list.css"]).replace(
        'data-face="paper"',
        'data-face="mono"',
      ),
    );
    expect(
      await page.evaluate(() => {
        const list = document.querySelector(".pl-scroll")!;
        const box = list.getBoundingClientRect();
        return (
          document.elementFromPoint(box.right - 1, box.top + box.height / 2)?.closest(".pl-scroll") === list
        );
      }),
    ).toBe(true);
  } finally {
    await page.close();
  }
});
