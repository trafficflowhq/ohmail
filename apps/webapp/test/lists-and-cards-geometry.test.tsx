import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import type { Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readerStatesPage } from "../../../packages/app/test/states/reader-states.mjs";
import { renderedUiFont, skipUnlessMeasuredFont } from "./_measured-font.js";
import { AddressText, Chip, MessageRow, StreamCard } from "@ohmail/ui";

/**
 * ═══ LISTS AND CARDS AT PHONE AND FOLDABLE WIDTHS — MEASURED IN A REAL ENGINE ═════════════════
 *
 * jsdom lays nothing out, so each property here is read off headless Chromium over the real
 * components and stylesheets:
 *
 *   · ONE SACRIFICE ORDER for "who · address · time" (row, stream card head, reader header): the
 *     time and an amount are whole, the name is whole on one line down to its 12ch floor, the
 *     address takes only the room left and leaves under 14ch or on a line under 280px; the
 *     delivered-to chip stands on a card head only at a 600px card.
 *   · A COLLAPSED CARD ENDS WITH ITS MAIL: 348 is a ceiling; the fade and the pill mark a cut.
 *   · EDGES AND GUTTERS: a hairline under the head of a scrolled list and over its foot while rows
 *     continue.
 *
 * Every arm has its RED CONTROL: the layout it replaced, re-applied as an override on the same
 * page, read by the same measurement, which must then find the defect.
 */

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium, expect: browserExpect } = require_("@playwright/test") as typeof import("@playwright/test");

const css = (p: string): string => readFileSync(resolve(process.cwd(), p), "utf8");
const SHEETS = [
  "packages/tokens/src/tokens.css",
  "packages/tokens/src/faces.css",
  "packages/ui/src/base.css",
  "packages/ui/src/primitives/address-text.css",
  "packages/ui/src/composites/row.css",
  "packages/ui/src/composites/list-pane.css",
  "packages/ui/src/composites/stream.css",
  "packages/ui/src/composites/message.css",
  "packages/ui/src/primitives/chip.css",
  "apps/webapp/app/app.css",
].map(css).join("\n");

/** The fixture's 15-character name the ruling pins the cut from; invented addresses only. */
const NAME = "Greta Lindqvist";
const ADDR = "greta@lindqvist-textile.invalid";

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
let staticPage: Page;
/** The face paper's text renders in here; the arms measured in Inter read it (`_measured-font.ts`). */
let uiFont: string | undefined;
beforeAll(async () => {
  browser = await chromium.launch();
  staticPage = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  // Only Chromium can identify the platform font. Run both measurements unconditionally elsewhere.
  if (browser.browserType().name() === "chromium") uiFont = await renderedUiFont(browser);
}, 120_000);
afterAll(async () => {
  await staticPage?.close();
  await browser?.close();
});

const doc = (body: string, extra = ""): string =>
  `<!doctype html><html><head><meta charset="utf-8"><style>${SHEETS}${extra}</style>
   <style>body{margin:0;font-family:system-ui,sans-serif}</style></head><body class="mo-canvas">${body}</body></html>`;

async function onPage<T>(html: string, fn: () => T): Promise<T> {
  await staticPage.setContent(html);
  return (await staticPage.evaluate(fn)) as T;
}

type LineReading = {
  line: number; nameCut: boolean; nameWrapped: boolean; addrShown: boolean; addrW: number; floor14: number;
  timeCut: boolean; amtCut: boolean; chipShown: boolean;
};

/** One "who · address · time" line, read the way a person sees it. */
const readLine = (): LineReading => {
  const line = document.querySelector(".row-top, .sc-line, .msg-from") as HTMLElement;
  const name = line.querySelector(".who, :scope > b, .msg-sender > b") as HTMLElement;
  const addr = line.querySelector(".addr, small") as HTMLElement | null;
  const text = addr?.firstElementChild as HTMLElement | null;
  const time = line.querySelector(".t") as HTMLElement;
  const amt = line.querySelector(".amt") as HTMLElement | null;
  const chip = line.querySelector(".sc-place") as HTMLElement | null;
  /* Drawn, as a person sees it: a hidden address is CLIPPED (so a screen reader keeps it), which
     leaves its box in place — so the clip is read as well as display and visibility. */
  const shown = (el: HTMLElement | null): boolean => {
    if (!el || el.getBoundingClientRect().width <= 1) return false;
    for (let e: HTMLElement | null = el; e && e !== line; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === "none" || cs.visibility !== "visible" || cs.clipPath === "inset(50%)") return false;
    }
    return true;
  };
  const probe = document.createElement("span");
  probe.textContent = "0".repeat(14);
  probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap";
  addr?.appendChild(probe);
  const floor14 = probe.getBoundingClientRect().width;
  probe.remove();
  const lh = parseFloat(getComputedStyle(name).lineHeight) || parseFloat(getComputedStyle(name).fontSize) * 1.4;
  return {
    line: line.getBoundingClientRect().width,
    nameCut: name.scrollWidth > name.clientWidth + 0.5,
    nameWrapped: name.getBoundingClientRect().height > lh * 1.5,
    addrShown: shown(addr) && shown(text),
    addrW: addr ? addr.getBoundingClientRect().width : 0,
    floor14,
    timeCut: time.scrollWidth > time.clientWidth + 0.5,
    amtCut: !!amt && amt.scrollWidth > amt.clientWidth + 0.5,
    chipShown: shown(chip),
  };
};

const rowMarkup = (width: number): string =>
  `<div class="rows" style="width:${width}px">${renderToStaticMarkup(
    <MessageRow id="r1" from={NAME} address={ADDR} time="21 Sep" subject="Swatches for the spring run" preview="Three weights, two dyes." />,
  )}</div>`;

const cardMarkup = (width: number, extra: Record<string, unknown> = {}): string =>
  `<div class="stream" style="width:${width}px;padding:0">${renderToStaticMarkup(
    <StreamCard
      id="c1" from="Harbour Supply" address="tickets@harbour-supply.invalid" time="21 Sep"
      subject="Your order is on its way" body="Two crates, one invoice." expandLabel="Expand" collapseLabel="Collapse"
      {...extra}
    />,
  )}</div>`;

/** The line rules this replaced: the name capped at a share of the row, the address shrinking beside it, no cut. */
const PRE_LINE = `
.row-top{container:none}.row-top .who{max-width:58%;min-width:0}
.row-top .addr{flex:1 1 auto;container:none;overflow:hidden;text-overflow:ellipsis;position:static;width:auto;height:auto;clip-path:none}
.row-top .addr > span{display:inline;visibility:visible;clip-path:none}
.sc-head{container:none}.sc-line b{min-width:0}
.sc-line .addr{flex:1 100 auto;container:none;overflow:hidden;text-overflow:ellipsis;display:block;position:static;width:auto;height:auto;clip-path:none}
.sc-line .addr > span{display:inline;visibility:visible;clip-path:none}
.sc-line .sc-place{display:inline-flex;flex:none}
.msg-from{container:none}.msg-from b{white-space:normal;min-width:0}
.msg-from small{flex:initial;container:none;display:inline;min-width:0;overflow:hidden;text-overflow:ellipsis}
.msg-from small > span{display:inline;visibility:visible}
.msg-from:has(> .msg-from-line) small{display:inline !important}.msg-from-line{display:none !important}
.msg-from .msg-sender{flex-wrap:nowrap;position:static;padding-left:3px;min-height:0}.msg-from .msg-sender > .av{position:static}
`;

describe("one sacrifice order: the time whole, the name whole on one line, the address gives first", () => {
  for (const width of [300, 330, 360, 420, 640]) {
    it(`a list row at ${width}px: neither the name nor the time is cut, and the address is ≥ 14ch or gone`, async () => {
      const r = await onPage(doc(rowMarkup(width)), readLine);
      expect(r.timeCut, "the date is cut").toBe(false);
      expect(r.nameCut, `the 15-character name is cut on a ${r.line}px line`).toBe(false);
      expect(r.nameWrapped).toBe(false);
      if (r.line < 280) expect(r.addrShown, `an address on a ${r.line}px line`).toBe(false);
      if (r.addrShown) expect(r.addrW, "the address is drawn under its 14ch floor").toBeGreaterThanOrEqual(r.floor14 - 1);
    }, 60_000);
  }

  it("the address is drawn wherever the line can give it 14ch (a 412px phone, a 1024px list)", async () => {
    // Positive control for the cut: at the widths the ruling expects an address it is there.
    for (const width of [340, 360]) {
      const r = await onPage(doc(rowMarkup(width)), readLine);
      expect(r.addrShown, `no address on a ${r.line}px line`).toBe(true);
    }
  }, 60_000);

  it("RED CONTROL: the 58% cap with a shrinking address cuts the name and the address at once", async () => {
    const r = await onPage(doc(rowMarkup(300), PRE_LINE), readLine);
    expect(r.nameCut && r.addrShown, "the replaced rules no longer cut both — this arm measures nothing").toBe(true);
  }, 60_000);

  for (const width of [358, 386]) {
    it(`a Receipts card head at a ${width}px card: name, amount and time whole; no crushed address`, async () => {
      const r = await onPage(doc(cardMarkup(width, { amount: "CHF 96.00", mailbox: "Work", mailboxTitle: "Delivered to Work" })), readLine);
      expect(r.nameCut, "the sender is cut").toBe(false);
      expect(r.amtCut || r.timeCut, "the amount or the time is cut").toBe(false);
      if (r.addrShown) expect(r.addrW).toBeGreaterThanOrEqual(r.floor14 - 1);
      expect(r.chipShown, "the delivered-to chip stands on a card under 600px").toBe(false);
    }, 60_000);
  }

  it("the delivered-to chip stands on the line of a 620px card, and on the open card's head below 600", async () => {
    const wide = await onPage(doc(cardMarkup(620, { mailbox: "Work", mailboxTitle: "Delivered to Work" })), readLine);
    expect(wide.chipShown, "no chip on a 620px card").toBe(true);
    const narrowOpen = await onPage(
      doc(cardMarkup(386, { mailbox: "Work", mailboxTitle: "Delivered to Work" }).replace('class="scast', 'class="scast open')),
      () => getComputedStyle(document.querySelector(".sc-place-alt")!).display,
    );
    expect(narrowOpen, "the open card under 600px does not say where it was delivered").not.toBe("none");
  }, 60_000);

  it("RED CONTROL: the chip on a phone card head takes the name's room", async () => {
    const r = await onPage(doc(cardMarkup(358, { mailbox: "claude-fixture@lindqvist-textile.invalid", mailboxTitle: "Delivered" }), PRE_LINE), readLine);
    expect(r.chipShown && r.nameCut, "the replaced rules no longer crush the name — this arm measures nothing").toBe(true);
  }, 60_000);

  const header = (width: number): string => `<article class="msg" style="width:${width + 68}px;max-width:none">
    <div class="msg-from">
      <button type="button" class="msg-sender"><span class="av s">F</span><b>Fixture Roles frf259</b><small>${renderToStaticMarkup(<AddressText address={ADDR} />)}</small></button>
      <span class="t num"><span class="msg-menu"><button type="button" class="msg-more">⋯</button></span><button type="button" class="stamp-toggle"><time>21 Sep</time></button></span>
      <p class="msg-from-line">from ${ADDR}</p>
    </div></article>`;
  const fromLineShown = () => {
    const l = document.querySelector(".msg-from-line") as HTMLElement;
    return getComputedStyle(l).display !== "none" && l.getBoundingClientRect().height > 0;
  };
  for (const width of [200, 240, 300, 360, 419, 430, 560]) {
    it(`the reader header at ${width}px: the name on one line, ⋯ and the time whole`, async () => {
      const r = await onPage(doc(header(width)), readLine);
      expect(r.nameWrapped, "the sender's name wraps").toBe(false);
      expect(r.timeCut, "the ⋯/time cluster is cut").toBe(false);
      if (r.line < 420) expect(r.addrShown, `an address in a ${r.line}px header`).toBe(false);
      if (r.addrShown) expect(r.addrW).toBeGreaterThanOrEqual(r.floor14 - 1);
      // HAND BACK H2: wherever the header drops the address, its own line states it; never both.
      const line = await staticPage.evaluate(fromLineShown);
      expect(line, "the address is on screen neither in the header nor on its own line").toBe(!r.addrShown);
    }, 60_000);
  }

  it("a header with room draws the whole address: the name is never padded (LOOK UGLY 1, UGLY 3)", async () => {
    // The 12ch "floor" was a pad: `min-width:min(100%,12ch)` widened a short name and the address
    // was cut to 14ch with ~180px free beside it. Red control: the pad, re-applied on the one-line,
    // address-shrinks-first header it was measured on (the header now wraps the address under the name).
    const read = () => {
      const s = document.querySelector(".msg-from small") as HTMLElement;
      const b = document.querySelector(".msg-from b") as HTMLElement;
      const range = document.createRange();
      range.selectNodeContents(b);
      const cut = [s, ...s.querySelectorAll<HTMLElement>("*")].some((e) => e.scrollWidth > e.clientWidth + 0.5);
      return { addrCut: cut, namePad: b.getBoundingClientRect().width - range.getBoundingClientRect().width };
    };
    const short = header(560).replace("Fixture Roles frf259", "Ben Arnold");
    const r = await onPage(doc(short), read);
    expect(r.addrCut, "the address is cut with room beside it").toBe(false);
    expect(r.namePad, "the name's box is wider than its text").toBeLessThanOrEqual(0.5);
    const pre = await onPage(doc(short, ".msg-from b{min-width:min(100%,12ch)}.msg-from .msg-sender{flex-wrap:nowrap}.msg-from small{flex:0 100 auto;min-width:14ch}.msg-from small > span{display:block;overflow:hidden;text-overflow:ellipsis}.msg-from .addr-dom{white-space:nowrap}"), read);
    expect(pre.addrCut, "the pad no longer cuts the address — this arm measures nothing").toBe(true);
  }, 60_000);

  it("a list row's short name is not padded, and the address keeps the width it had", async (ctx) => {
    if (uiFont !== undefined) skipUnlessMeasuredFont(uiFont, ctx);
    const read = () => {
      const b = document.querySelector(".who") as HTMLElement;
      const range = document.createRange();
      range.selectNodeContents(b);
      return b.getBoundingClientRect().width - range.getBoundingClientRect().width;
    };
    const row = rowMarkup(400).replace(NAME, "Ben Arnold");
    expect(await onPage(doc(row), read), "the name's box is wider than its text").toBeLessThanOrEqual(0.5);
    expect(await onPage(doc(row, ".row-top .who{min-width:min(100%,12ch)}"), read), "red control: the pad").toBeGreaterThan(2);
  }, 60_000);

  it("a header 420px wide and up draws the address, cut no narrower than 14ch", async () => {
    // Positive control for the 420 cut: the address is there wherever the header can hold it.
    for (const width of [430, 560]) {
      const r = await onPage(doc(header(width)), readLine);
      expect(r.addrShown, `no address in a ${r.line}px header`).toBe(true);
      expect(r.addrW).toBeGreaterThanOrEqual(r.floor14 - 1);
    }
  }, 60_000);

  it("RED CONTROL: the replaced header wraps the name word by word", async () => {
    const r = await onPage(doc(header(300), PRE_LINE), readLine);
    expect(r.nameWrapped, "the replaced header no longer wraps — this arm measures nothing").toBe(true);
  }, 60_000);
});

describe("a collapsed card ends where its mail ends; the fade and the pill mark a cut", () => {
  /** A viewer card whose body is `h` px tall, in the state StreamCard's measurement puts it in. */
  const viewer = (h: number, fits: boolean): string => cardMarkup(358).replace(
    /<div class="sc-clip">[\s\S]*?<div class="sc-fade"><\/div><\/div>/,
    `<div class="sc-clip"><div class="sc-viewer"><div class="body" style="height:${h}px"></div></div><div class="sc-fade"></div></div>`,
  ).replace('class="scast', `class="scast viewer${fits ? " short" : ""}`);
  const readCard = () => {
    const clip = document.querySelector(".sc-clip") as HTMLElement;
    const body = clip.querySelector(".sc-viewer, .sc-body") as HTMLElement;
    const shown = (s: string) => {
      const cs = getComputedStyle(document.querySelector(s)!);
      return cs.display !== "none" && cs.opacity !== "0";
    };
    return {
      clip: clip.getBoundingClientRect().height,
      voidPx: clip.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom,
      cut: clip.scrollHeight > clip.clientHeight + 1,
      pill: shown(".sc-x"), fade: shown(".sc-fade"),
    };
  };

  it("a short letter's card ends under it: no void, no pill, no fade", async () => {
    const r = await onPage(doc(viewer(150, true)), readCard);
    expect(r.voidPx, "the card holds empty room under the mail").toBeLessThanOrEqual(24);
    expect(r.clip).toBeLessThan(348);
    expect(r.pill || r.fade, "a pill or a fade over a mail that is all there").toBe(false);
  }, 60_000);

  it("a waiting card reserves its own estimate, not the clamp", async () => {
    const html = doc(cardMarkup(358, { bodyState: "loading", loadingLabel: "Loading", estWidthPx: 358 }));
    const r = await onPage(html, readCard);
    expect(r.clip, "the waiting card reserves less than its floor").toBeGreaterThanOrEqual(119.5);
    expect(r.clip, "the waiting card reserves the whole clamp").toBeLessThan(348);
  }, 60_000);

  it("RED CONTROL: the fixed 348 box holds a void under a short letter", async () => {
    const r = await onPage(doc(viewer(150, false), ".scast.viewer:not(.open) .sc-clip{height:348px}"), readCard);
    expect(r.voidPx, "the replaced box no longer holds a void — this arm measures nothing").toBeGreaterThan(24);
  }, 60_000);
});

describe("edges and gutters", () => {
  const list = (attrs: string): string => `<div class="list-col" ${attrs} style="height:400px">
    <div class="vhead"><h1>Ohbox</h1></div>
    <div class="scroller">${Array.from({ length: 20 }, (_, i) => `<div class="row" style="height:60px">${i}</div>`).join("")}</div>
    <div class="list-hints"><span>? shortcuts</span></div></div>`;
  const edges = () => ({
    head: getComputedStyle(document.querySelector(".vhead")!).boxShadow,
    foot: getComputedStyle(document.querySelector(".list-hints")!).boxShadow,
  });

  it("a scrolled list draws a hairline under its head, and one over its foot while rows continue", async () => {
    const on = await onPage(doc(list("data-scrolled data-more-below")), edges);
    expect(on.head, "no edge under the head of a scrolled list").not.toBe("none");
    expect(on.foot, "no edge over the hints strip with rows below").not.toBe("none");
    const off = await onPage(doc(list("")), edges);
    expect([off.head, off.foot], "an edge drawn over a list that has not scrolled").toEqual(["none", "none"]);
  }, 60_000);

});

describe("in a 300px list column (the two-pane band) the rows keep their text", () => {
  /** The list column as the app draws it: the container every rule here asks. */
  const column = (inner: string, view = "view-ohbox"): string =>
    `<section class="view split ${view}"><div class="list-col" style="width:300px"><div class="scroller"><div class="rows">${inner}</div></div></div></section>`;
  const NO_COLUMN = ".list-col{container:none}";

  const screenerRow = renderToStaticMarkup(
    <MessageRow id="s1" from="Lena Kaufmann" time="08:40" subject="Kleine Ergänzung" preview="Nochmals kurz"
      avatarInitial="L" avatarHue={20} aiSuggestion={{ destLabel: "Screened out", confidence: 0.97 }}
      actions={<button type="button" className="scn-act scn-act-yes">Accept</button>} />,
  );
  const readScreener = () => {
    const name = document.querySelector(".who") as HTMLElement;
    const text = document.querySelector(".sr-main, .row-top")!.getBoundingClientRect();
    const act = document.querySelector(".scn-act")!.getBoundingClientRect();
    return { nameCut: name.scrollWidth > name.clientWidth + 0.5, below: act.top >= text.bottom - 1 };
  };

  it("the Screener's Accept stands under the row's text, and the name is whole", async () => {
    const r = await onPage(doc(column(screenerRow, "view-screener")), readScreener);
    expect(r.below, "Accept still stands beside the text in a 300px column").toBe(true);
    expect(r.nameCut, "the sender's name is cut").toBe(false);
    // RED CONTROL: without the column container Accept takes the row's side again.
    const pre = await onPage(doc(column(screenerRow, "view-screener"), NO_COLUMN), readScreener);
    expect(pre.below, "the column rule no longer decides this — this arm measures nothing").toBe(false);
  }, 60_000);

  const historyRow = renderToStaticMarkup(
    <MessageRow id="h1" from="Brandung Records" time="10:20" subject="Your tickets — Sommernacht Open Air" preview="2 × Stehplatz"
      place="ohmail/Receipts" amount="CHF 96.00" />,
  );
  const readHistory = () => {
    const subj = document.querySelector(".subj") as HTMLElement;
    const place = document.querySelector(".badge.place") as HTMLElement | null;
    const probe = document.createElement("span");
    probe.textContent = "0".repeat(14);
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap";
    subj.appendChild(probe);
    const floor = probe.getBoundingClientRect().width;
    probe.remove();
    return {
      subj: subj.getBoundingClientRect().width, floor,
      placeShown: !!place && getComputedStyle(place).display !== "none" && place.getBoundingClientRect().width > 0,
    };
  };

  it("a History row's place badge leaves first, and the subject has the room it held", async () => {
    const r = await onPage(doc(column(historyRow, "view-history")), readHistory);
    expect(r.placeShown, "the place badge still takes the subject's room").toBe(false);
    expect(r.subj, "the subject is cut under 14ch").toBeGreaterThanOrEqual(r.floor - 1);
    const pre = await onPage(doc(column(historyRow, "view-history"), NO_COLUMN), readHistory);
    expect(pre.placeShown, "the column rule no longer decides this — this arm measures nothing").toBe(true);
  }, 60_000);

  it("above a 380px column a place badge stays whole, as every badge (LOOK UGLY 2)", async () => {
    const row = renderToStaticMarkup(
      <MessageRow id="h2" from="Brandung Records" time="10:20" subject="Tickets" preview="2 × Stehplatz"
        place="ohmail/Receipts/Tickets" amount="CHF 96.00" threadCount={4} hasAttachment
        tags={[{ name: "Paperwork", hue: "ochre" as const }]} />,
    );
    const html = `<section class="view split view-history"><div class="list-col" style="width:400px"><div class="scroller"><div class="rows">${row}</div></div></div></section>`;
    const read = () => {
      const b = document.querySelector(".badge.place") as HTMLElement;
      return { shown: b.getBoundingClientRect().width > 0, cut: b.scrollWidth > b.clientWidth + 0.5 };
    };
    const r = await onPage(doc(html), read);
    expect(r.shown, "no place badge in a 400px column — this arm measures nothing").toBe(true);
    expect(r.cut, "the place badge is cut to an ellipsis at a wide width").toBe(false);
    const pre = await onPage(doc(html, ".row .badges > .bdg-tail > .badge.place{display:block;flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}"), read);
    expect(pre.cut, "the ellipsis rule no longer cuts it here — this arm measures nothing").toBe(true);
  }, 60_000);

  const aiChip = `<div class="reads-chip-row">${renderToStaticMarkup(
    <Chip variant="ai" actions={[{ label: "Approve", onPress: () => {} }, { label: "Correct", onPress: () => {} }]}>
      News — AI 0.87: newsletter fingerprint
    </Chip>,
  )}</div>`;
  const readChip = () => {
    const chip = document.querySelector(".chip") as HTMLElement;
    const textNode = [...chip.childNodes].find((n) => n.nodeType === 3 && n.textContent!.trim())!;
    const range = document.createRange();
    range.selectNodeContents(textNode);
    const lines = range.getClientRects().length;
    const textBottom = range.getBoundingClientRect().bottom;
    const act = chip.querySelector(".mini")!.getBoundingClientRect();
    return { lines, actionsBelow: act.top >= textBottom - 1 };
  };

  it("the News AI chip in a 300px column: the sentence across the chip, Approve · Correct under it", async () => {
    const r = await onPage(doc(column(aiChip, "view-reads")), readChip);
    expect(r.actionsBelow, "the verbs still stand beside the sentence").toBe(true);
    expect(r.lines, "the sentence still stacks word by word").toBeLessThanOrEqual(2);
    const pre = await onPage(doc(column(aiChip, "view-reads"), NO_COLUMN), readChip);
    expect(pre.lines, "the replaced shape no longer stacks — this arm measures nothing").toBeGreaterThan(2);
  }, 60_000);

  const reader = `<!--x--><div class="read-col" style="width:364px;height:600px;overflow:auto"><button type="button" class="read-col-close">×</button>
    <article class="msg"><div class="msg-from"><button type="button" class="msg-sender"><span class="av s">P</span><b>Petra Wyss</b><small><span>${ADDR}</span></small></button>
    <span class="t num"><span class="msg-menu"><button type="button" class="msg-more">⋯</button></span><button type="button" class="stamp-toggle"><time>10:39</time></button></span></div>
    <h2>Invitation: Tech check</h2></article></div>`;
  const readClose = () => {
    const c = document.querySelector(".read-col-close")!.getBoundingClientRect();
    const h = document.querySelector(".msg-from")!.getBoundingClientRect();
    return { centreGap: Math.abs((c.top + c.bottom) / 2 - (h.top + h.bottom) / 2), clear: c.right <= h.left + 0.5, shown: c.width > 0 };
  };

  it("the inline reader's close shares the one-line header's row, at its left, under a thumb", async () => {
    const page = await browser!.newPage({ viewport: { width: 800, height: 700 }, isMobile: true, hasTouch: true });
    try {
      const head = '<meta name="viewport" content="width=device-width,initial-scale=1">';
      await page.setContent(doc(reader).replace("<head>", `<head>${head}`));
      const r = await page.evaluate(readClose);
      expect(r.shown, "no close under a coarse pointer in the band — this arm measures nothing").toBe(true);
      expect(r.centreGap, "the close is not on the header's row").toBeLessThanOrEqual(4);
      expect(r.clear, "the close stands over the header").toBe(true);
      // RED CONTROL: the ladder's first placement put it on a row of its own above the header.
      await page.setContent(doc(reader, "@media (pointer: coarse){.read-col-close{display:inline-flex !important;margin:10px 10px -48px auto !important}.read-col > .msg > .msg-from{margin-left:0 !important}.read-col > .msg{padding-top:26px !important}}").replace("<head>", `<head>${head}`));
      expect((await page.evaluate(readClose)).centreGap, "the replaced placement is on the header's row — this arm measures nothing").toBeGreaterThan(4);
    } finally {
      await page.close();
    }
  }, 60_000);
});

let shortHtml: string | undefined;
async function shortStream() {
  const page = await browser!.newPage({ viewport: { width: 1440, height: 900 } });
  const origin = "https://short-stream.states.invalid";
  const html = shortHtml ??= await readerStatesPage("packages/app/test/states/streams-page.tsx");
  await page.route(`${origin}/**`, (route) =>
    route.fulfill({ contentType: "text/html; charset=utf-8", body: html }),
  );
  await page.goto(`${origin}/?body=short`);
  const list = page.getByRole("list", { name: "News", exact: true });
  const stream = page.getByRole("region", { name: "News stream" });
  await stream.getByRole("heading", { name: "Issue 0", exact: true }).waitFor();
  return { page, list, stream };
}

describe("hand back 1: the keyboard, the accessibility tree, the Screener at 360", () => {
  // The original case names identify the checklist entries. The approved keyboard path is through the list.
  it("a short card's pill is out of sight at rest and reachable by Tab, drawn on keyboard focus (H1)", async () => {
    const { page, list, stream } = await shortStream();
    try {
      const first = list.getByRole("button", { name: /Issue 0$/ });
      const next = list.getByRole("button", { name: /Issue 1$/ });
      const card = stream.getByRole("article").filter({ has: page.getByRole("heading", { name: "Issue 1", exact: true }) });
      await first.focus();
      await browserExpect(first).toHaveAttribute("aria-current", "true");
      await page.keyboard.press("j");
      await browserExpect(next).toBeFocused();
      await browserExpect(next).toHaveAttribute("aria-current", "true");
      await browserExpect(next).toHaveAccessibleDescription(/Press Enter on its row to open this message/);
      await browserExpect(card).toHaveAccessibleDescription("Press Enter on its row to open this message");
      await browserExpect(card.getByRole("button", { name: "Expand", includeHidden: true })).toHaveCount(0);
      await page.keyboard.press("Enter");
      await browserExpect(card.getByRole("button", { name: "Collapse" })).toHaveAttribute("aria-expanded", "true");
      await browserExpect(page.getByRole("toolbar", { name: "Actions" }).getByRole("button", { name: "Reply" })).toBeFocused();
    } finally {
      await page.close();
    }
  }, 60_000);

  it("the focused pill covers no line of the card's text (VERIFY L2)", async () => {
    const { page, list, stream } = await shortStream();
    try {
      await list.getByRole("button", { name: /Issue 0$/ }).focus();
      const card = stream.getByRole("article").filter({ has: page.getByRole("heading", { name: "Issue 0", exact: true }) });
      const body = card.getByText("Thank you for reading.", { exact: true });
      const textBox = (await body.boundingBox())!;
      const cardBox = (await card.boundingBox())!;
      expect(textBox.y).toBeGreaterThanOrEqual(cardBox.y);
      expect(textBox.y + textBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height);
      await browserExpect(card.getByRole("button", { name: "Expand", includeHidden: true })).toHaveCount(0);
    } finally {
      await page.close();
    }
  }, 60_000);

  it("a card head's clipped address stays in the accessibility tree (LOW 3)", async () => {
    const page = await browser!.newPage({ viewport: { width: 600, height: 700 } });
    try {
      await page.setContent(doc(cardMarkup(300)));
      const tree = await page.locator(".sc-head").ariaSnapshot();
      expect(tree, "the hidden address left the card head's accessible text").toContain("tickets@harbour-supply.invalid");
      const geo = await page.evaluate(() => (document.querySelector(".sc-line .addr") as HTMLElement).getBoundingClientRect().width);
      expect(geo, "premise: the address is out of sight on a 248px line").toBeLessThanOrEqual(1);
      await page.setContent(doc(cardMarkup(300), ".sc-line .addr{display:none !important}"));
      expect(await page.locator(".sc-head").ariaSnapshot(), "red control").not.toContain("tickets@harbour-supply.invalid");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("the Screener at a 344px column: the suggestion's cut shows an ellipsis and the time stays on its line (LOW 4)", async (ctx) => {
    if (uiFont !== undefined) skipUnlessMeasuredFont(uiFont, ctx);
    const row = renderToStaticMarkup(
      <MessageRow id="s2" from="JackpotJodel Promo" time="Mo. 06:58" subject="Sie haben 3 Freispiele gewonnen" preview="x"
        avatarInitial="J" avatarHue={20} aiSuggestion={{ destLabel: "Aussortiert und noch etwas länger", confidence: 0.97 }}
        actions={<button type="button" className="scn-act scn-act-yes">Übernehmen</button>} />,
    );
    const html = `<section class="view split view-screener"><div class="list-col" style="width:344px"><div class="scroller"><div class="rows">${row}</div></div></div></section>`;
    const read = () => {
      const chip = document.querySelector(".sr-chips > .badge") as HTMLElement;
      const top = document.querySelector(".row-top")!.getBoundingClientRect();
      const t = document.querySelector(".row-top .t")!.getBoundingClientRect();
      return { chipBlock: getComputedStyle(chip).display === "block", chipCut: chip.scrollWidth > chip.clientWidth, timeOut: t.right > top.right + 0.5 };
    };
    const r = await onPage(doc(html), read);
    expect(r.chipCut, "premise: the suggestion is cut in this column").toBe(true);
    expect(r.chipBlock, "the cut badge is a flex box, which draws no ellipsis").toBe(true);
    expect(r.timeOut, "the time leaves its line").toBe(false);
    const pre = await onPage(doc(html, ".row-top .who{min-width:min(100%,12ch)}.sr-chips > .badge{display:inline-flex}"), read);
    expect(pre.chipBlock || !pre.timeOut, "red control: the replaced rules no longer show the defect").toBe(false);
  }, 60_000);
});

/**
 * THE SCREENER'S HEADS COVER NO LETTER AND NO ROW (a tester, 0.30.8: the newest held letter's subject
 * half under the "Screened · N held" bar). The registered Screener bundled and mounted
 * in Chromium: the newest letter's sender line lands below the sticky decision bar, and the list's
 * first row below the list's head, in both looks and at every width, after the cursor's walk too.
 */
describe("the Screener: the newest letter clears the decision bar, the first row the list head", () => {
  const origin = "https://screener-geometry.states.invalid";
  let pageHtml = "";
  beforeAll(async () => {
    pageHtml = await readerStatesPage("apps/webapp/test/screener-geometry-page.tsx");
  }, 120_000);

  const readHeads = (reading: HTMLElement) => {
    const box = (el: Element) => el.getBoundingClientRect().toJSON() as { top: number; bottom: number };
    const newest = [...reading.querySelectorAll("article")].at(-1)!;
    const subject = newest.querySelector("h2")!;
    return {
      bar: box(reading.querySelector(".oh-sheet-fixed-head")!),
      line: box(newest.querySelector("[data-sender-line]")!),
      subject: box(subject),
      col: box(reading),
      newest: subject.textContent,
    };
  };
  const reading = (page: Page) => page.getByRole("region", { name: "Vane Offers 0", exact: true });
  const senderList = (page: Page) => page.getByRole("list", { name: "Screener", exact: true });
  const firstSender = (page: Page) => senderList(page).getByRole("button", { name: /Vane Offers 0(?:\b|$)/ }).locator("xpath=parent::*[@data-listing]");
  const listPort = (page: Page) => page.locator(".pl-scroll").filter({ has: senderList(page) });
  const belowBar = (h: ReturnType<typeof readHeads>) => h.line.top >= h.bar.bottom - 0.5;

  async function clearList(page: Page, where: string) {
    const port = listPort(page);
    await senderList(page).waitFor({ state: "visible" });
    await port.waitFor({ state: "visible" });
    const row = await firstSender(page).boundingBox();
    const scroller = await port.boundingBox();
    const head = await page.locator(".sc-list").filter({ has: senderList(page) }).locator("header").boundingBox();
    expect(row, `${where}: the first sender is visible`).not.toBeNull();
    expect(scroller, `${where}: the scrollport is visible`).not.toBeNull();
    expect(head, `${where}: the list head is visible`).not.toBeNull();
    expect(row!.y, `${where}: the first row is under the list's head`).toBeGreaterThanOrEqual(head!.y + head!.height - 0.5);
    expect(row!.y, `${where}: the first row starts above the list's scrollport`).toBeGreaterThanOrEqual(scroller!.y - 0.5);
  }

  async function mount(width: number, height: number, face: string, theme: string): Promise<Page> {
    const page = await browser!.newPage({ viewport: { width, height } });
    const url = `${origin}/?face=${face}&theme=${theme}`;
    try {
      await page.route(`${origin}/**`, (route) => route.fulfill({ contentType: "text/html", body: pageHtml }));
      await page.goto(url);
      // Press where the subject is drawn. On a touch layout the row's open control takes the press.
      const drawn = (await firstSender(page).locator(".oh-row-subject").boundingBox())!;
      await page.mouse.click(drawn.x + Math.min(8, drawn.width / 2), drawn.y + drawn.height / 2);
      await reading(page).getByRole("heading", { name: /^Offer 0\/0:/ }).waitFor();
      await reading(page).locator("[data-reading-scroll]").evaluate((read) => new Promise<void>((done) => {
        let last = "", same = 0, n = 0;
        const tick = () => {
          const now = `${read.scrollTop}:${read.scrollHeight}`;
          same = now === last ? same + 1 : 0;
          last = now;
          if (same >= 10 || ++n > 300) done();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }));
      return page;
    } catch (error) {
      await page.close();
      throw error;
    }
  }
  const clear = (h: ReturnType<typeof readHeads>, where: string) => {
    expect(h.newest, `${where}: premise: the newest letter is the last card`).toContain("Offer 0/0:");
    expect(belowBar(h), `${where}: the newest letter's sender line is under the decision bar`).toBe(true);
    expect(h.subject.bottom, `${where}: the newest letter's subject is below the column`).toBeLessThanOrEqual(h.col.bottom + 0.5);
  };

  const LOOKS: ReadonlyArray<[string, string]> = [["mono", "dark"], ["paper", "light"]];
  const SIZES: ReadonlyArray<[number, number]> = [[390, 760], [800, 700], [1100, 800], [1920, 1080]];
  for (const [face, theme] of LOOKS) {
    for (const [width, height] of SIZES) {
      it(`${face} ${theme} at ${width}px: the newest letter lands below the bar, the first row below the head`, async () => {
        const page = await mount(width, height, face, theme);
        try {
          clear(await reading(page).evaluate(readHeads), `${face} ${width}px`);
          if (width !== 390) await clearList(page, `${face} ${width}px`);
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  }

  it("the cursor walked down the list and back leaves the first row clear of the head", async () => {
    const page = await mount(1100, 600, "mono", "dark");
    try {
      await firstSender(page).locator(".oh-row-open").focus();
      for (let i = 0; i < 23; i++) await page.keyboard.press("j");
      expect(await senderList(page).getByRole("button", { name: /Vane Offers 23/ }).and(page.locator('[aria-current="true"]')).locator("xpath=parent::*[@data-listing]").count()).toBe(1);
      const walked = await listPort(page).evaluate((scroller) => scroller.scrollTop);
      expect(walked, "premise: the walk scrolled the list").toBeGreaterThan(0);
      for (let i = 0; i < 23; i++) await page.keyboard.press("k");
      clear(await reading(page).evaluate(readHeads), "after the walk");
      await clearList(page, "after the walk");
    } finally {
      await page.close();
    }
  }, 60_000);

  it("red control: the 0.30.8 landing (the newest letter at the column's top) is read as covered", async () => {
    const page = await mount(1920, 1080, "mono", "dark");
    try {
      const before = await reading(page).evaluate(readHeads);
      expect(belowBar(before), "premise: the mounted landing clears the head").toBe(true);
      const offset = before.line.top - before.bar.bottom + 14;
      const moved = await reading(page).locator("[data-reading-scroll]").evaluate((port, offset) => {
        const before = port.scrollTop;
        port.style.overflowAnchor = "none";
        port.style.paddingBottom = `calc(${getComputedStyle(port).paddingBottom} + ${offset * 2}px)`;
        port.scrollTop = before + offset;
        return port.scrollTop - before;
      }, offset);
      expect(moved, "premise: the port scrolled by the offset").toBeGreaterThanOrEqual(offset - 1);
      expect(belowBar(await reading(page).evaluate(readHeads)), "the same measurement detects the overlap").toBe(false);
    } finally {
      await page.close();
    }
  }, 60_000);
});
