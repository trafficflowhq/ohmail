/**
 * THE TOOLBAR'S OWN MUTATIONS DO NOT TOUCH THE CONVERSATION ABOVE. A reading sheet of a long conversation is laid
 * out in Chromium; each toolbar mutation the panel's fit makes — a verb losing its word, a verb leaving the layout,
 * each with its forced width read — restyles the bar alone and never the letters. A whole-sheet inherited color
 * proves the counter sees a real change when one happens.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chromium, pageOf } from "../support/browser-page.js";
import { ROOMS } from "../support/fake-window.js";

const LETTERS = 50;
/** The web app loads the calendar's rules in mail too: none of them may ask below the mail's frame. */
const CALENDAR = "packages/app/src/calendar/placement.css";

function letter(i: number): string {
  return (
    `<article class="rd-letter" data-id="l${i}">` +
    `<header class="rd-letter-head"><b class="oh-row-who">Sender ${i}</b><time class="oh-row-when">08:4${i % 10}</time></header>` +
    `<div data-read-body=""><div class="mb" data-look="reader">` +
    `<p class="msg-p">Hello, this is the note about letter ${i}.</p>` +
    `<p class="msg-p">It says what the figures mean and where they stand in the letter.</p>` +
    `<p class="msg-p">The rest of the letter follows below the signature.</p>` +
    `</div></div></article>`
  );
}

function warningRow(id: string, sentence: string, short: string | null): string {
  return (
    `<div class="oh-row-slot" id="${id}"><div class="oh-row" role="button" tabindex="0">` +
    `<span class="oh-row-first"><b class="oh-row-who">Someone</b><time class="oh-row-when">08:40</time></span>` +
    `<span class="oh-row-second"><span class="oh-row-warning">` +
    `<span class="oh-row-flag-sign" role="img" aria-label="Sender warning"></span>` +
    `<span class="oh-row-warning-words">${sentence}</span>` +
    (short ? `<span class="oh-row-warning-words" data-short="" title="${sentence}">${short}</span>` : "") +
    `</span></span></div></div>`
  );
}

const world = {
  root: 'data-device="desktop" data-product="mail" data-touch="0"',
  html:
    `<div class="oh-root fr-root"><div class="fr-frame" data-rail="words" data-size="large">` +
    `<div class="fr-columns" data-columns="2"><main class="fr-main">` +
    `<section class="fr-list"><div class="oh-rows" role="list">` +
    `${warningRow("slot-whole", "Sender not verified", null)}${warningRow("slot-both", "Sender not verified", "Not verified")}` +
    `</div></section>` +
    `<section class="fr-reading"><div class="rd-column">` +
    `<div class="oh-sheet" data-kind="reading"><div class="oh-sheet-body"><div class="oh-sheet-gutter"></div>` +
    `<div class="oh-sheet-scroll" data-reading-scroll=""><div class="oh-sheet-run">` +
    `<div class="rd-letter" id="gloss-letter"><span class="gloss"><button type="button" class="gloss-t" aria-expanded="false" aria-label="What this means"></button>` +
    `<span class="gloss-pop oh-gloss-pop" hidden>What this letter's protection means.</span></span></div>` +
    `${Array.from({ length: LETTERS }, (_, i) => letter(i)).join("")}` +
    `</div></div></div>` +
    `<div class="oh-sheet-foot"><div class="oh-actionpanel" data-folds=""><div class="oh-actionpanel-bar" role="toolbar" aria-label="Letter">` +
    `<button type="button" class="oh-control oh-actionpanel-verb" data-rank="1" data-id="answer">Answer</button>` +
    `<button type="button" class="oh-control oh-actionpanel-verb" data-rank="2" data-id="forward">Forward</button>` +
    `<button type="button" class="oh-control oh-actionpanel-verb" data-rank="3" data-id="archive" hidden>Archive</button>` +
    `<button type="button" class="oh-control oh-actionpanel-verb" data-more="" data-behind="" hidden>More</button>` +
    `</div></div></div>` +
    `</div></div></section></main></div></div></div>`,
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

/** The elements the most of any one style pass the three steps forced: the two toolbar mutations and the control. */
async function toolbarRestyled(): Promise<{
  inside: number;
  short: number;
  hide: number;
  control: number;
}> {
  const page = await browser!.newPage({
    viewport: { width: ROOMS.desktop.width, height: ROOMS.desktop.height },
  });
  try {
    await page.setContent(pageOf(world, "", [CALENDAR]));
    const inside = await page.evaluate(() => document.querySelectorAll(".oh-sheet-run *").length);
    const steps = {
      short: () => {
        const bar = document.querySelector<HTMLElement>(".oh-actionpanel-bar")!;
        bar.querySelector<HTMLElement>('[data-id="answer"]')!.dataset.short = "";
        void bar.scrollWidth;
      },
      hide: () => {
        const bar = document.querySelector<HTMLElement>(".oh-actionpanel-bar")!;
        bar.querySelector<HTMLElement>('[data-id="forward"]')!.hidden = true;
        void bar.scrollWidth;
      },
      control: () => {
        document.querySelector<HTMLElement>(".oh-sheet")!.style.color = "rgb(10, 20, 30)";
        void document.body.offsetHeight;
      },
    };
    const seen = { inside, short: 0, hide: 0, control: 0 };
    for (const step of ["short", "hide", "control"] as const) {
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

describe("the toolbar's mutations restyle the bar, not the conversation", () => {
  it("a verb losing its word and a verb leaving the layout each leave a pass below the letters, while the control reaches them", async () => {
    const seen = await toolbarRestyled();
    expect(seen.inside).toBeGreaterThan(LETTERS * 6);
    /* A pass that "reaches the letters" covers at least everything the letters hold. */
    expect(seen.short).toBeLessThan(seen.inside);
    expect(seen.hide).toBeLessThan(seen.inside);
    /* Yet the mutation still restyles something local. */
    expect(seen.short).toBeGreaterThan(0);
    expect(seen.hide).toBeGreaterThan(0);
    expect(seen.control).toBeGreaterThanOrEqual(seen.inside);
  }, 120_000);
});

describe("the warning's two forms and the help card", () => {
  it("a warning with no short form stays visible whole on a computer", async () => {
    const page = await browser!.newPage({
      viewport: { width: ROOMS.desktop.width, height: ROOMS.desktop.height },
    });
    try {
      await page.setContent(pageOf(world, "", [CALENDAR]));
      const display = await page.evaluate(
        () => getComputedStyle(document.querySelector("#slot-whole .oh-row-warning-words")!).display,
      );
      expect(display).not.toBe("none");
    } finally {
      await page.close();
    }
  }, 120_000);

  it("with both forms a computer shows the short one; a finger the long one until the slot says short", async () => {
    const page = await browser!.newPage({
      viewport: { width: ROOMS.desktop.width, height: ROOMS.desktop.height },
    });
    try {
      await page.setContent(pageOf(world, "", [CALENDAR]));
      const shown = await page.evaluate(() => {
        const slot = document.querySelector("#slot-both")!;
        const whole = slot.querySelector<HTMLElement>(".oh-row-warning-words:not([data-short])")!;
        const brief = slot.querySelector<HTMLElement>(".oh-row-warning-words[data-short]")!;
        const seen: Record<string, [string, string]> = {};
        const read = (step: string): void => {
          seen[step] = [getComputedStyle(whole).display, getComputedStyle(brief).display];
        };
        read("computer");
        document.documentElement.setAttribute("data-touch", "1");
        read("finger");
        slot.setAttribute("data-warning-short", "");
        read("finger-short");
        return seen;
      });
      expect(shown.computer).toEqual(["none", "block"]);
      expect(shown.finger).toEqual(["block", "none"]);
      expect(shown["finger-short"]).toEqual(["none", "block"]);
    } finally {
      await page.close();
    }
  }, 120_000);

  it("a help card open under a sheet run suspends the pull animation, and shutting it restores it", async () => {
    const page = await browser!.newPage({
      viewport: { width: ROOMS.desktop.width, height: ROOMS.desktop.height },
      reducedMotion: "no-preference",
    });
    try {
      await page.setContent(pageOf(world, "", [CALENDAR]));
      const animation = await page.evaluate(() => {
        const piece = document.querySelector<HTMLElement>("#gloss-letter")!;
        const trigger = piece.querySelector<HTMLElement>(".gloss-t")!;
        const card = piece.querySelector<HTMLElement>(".oh-gloss-pop")!;
        const read = (): string => getComputedStyle(piece).animationName;
        const shut = read();
        trigger.setAttribute("aria-expanded", "true");
        card.hidden = false;
        const open = read();
        trigger.setAttribute("aria-expanded", "false");
        card.hidden = true;
        const shutAgain = read();
        return { shut, open, shutAgain };
      });
      expect(animation.open).toBe("none");
      expect(animation.shutAgain).toBe(animation.shut);
      expect(animation.shut).not.toBe("none");
    } finally {
      await page.close();
    }
  }, 120_000);
});
