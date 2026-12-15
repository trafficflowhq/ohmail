import { createRequire } from "node:module";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MessageHead } from "@ohmail/ui/mail";
import { DEVICES, entryCss, fontsCss, type Device } from "../../../packages/ui/test/compare/harness.js";

/**
 * THE OPEN MESSAGE'S HEAD KEEPS ITS LINES WHEN THE SENDER HAS NO NAME.
 *
 * A sender printed by the address alone stood in the name's place, beside the menu and the time: on a phone the
 * local part shrank to one letter and the domain broke onto a second line between its letters, and the recipients
 * wrapped under it. Measured in headless Chromium over the kit's `MessageHead` in the mail entry's own stylesheets,
 * in a box as wide as the reader's card is in a window 360, 390 and 600 px wide. Every address is invented.
 */

const require_ = createRequire(resolve(process.cwd(), "package.json"));
const { chromium, webkit } = require_("@playwright/test") as typeof import("@playwright/test");

const SENDER = "nora.s@gartenwerk.invalid";
const LONG_SENDER = "giulia.ferrari.accounts.payable@terracotta-studio.invalid";
const OWN = "you (mira.lindqvist@gartenwerk.invalid)";
const COPIED = "ingrid.aalberg@gartenwerk.invalid";

/** What the reader's card keeps to its sides of a window, as the phone draws it. */
const CARD_SIDES = 66;
const CASES: readonly { window: number; device: Device }[] = [
  { window: 360, device: "phone" },
  { window: 390, device: "phone" },
  { window: 600, device: "fold" },
  { window: 600, device: "desktop" },
];

let browser: Awaited<ReturnType<typeof chromium.launch>> | null = null;
beforeAll(async () => {
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

const page = async (width: number, device: Device, address: string, touch?: boolean): Promise<string> => {
  const root = {
    "data-face": "paper",
    "data-scheme": "light",
    ...DEVICES[device].root,
    ...(touch === undefined ? {} : { "data-touch": touch ? "1" : "0" }),
    "data-icons": "1",
    "data-rm": "1",
  };
  const attrs = Object.entries(root)
    .map(([k, v]) => ` ${k}="${v}"`)
    .join("");
  const head = renderToStaticMarkup(
    <MessageHead
      sender={{ name: address, address }}
      menu={{ label: "Message" }}
      stamp={{ when: "yesterday 10:00", full: false, title: "Wed 9 Dec 2026 10:00" }}
      to={[
        { word: "to", people: [{ name: OWN, own: true }, { name: "Jonas Reber" }] },
        { word: "cc", people: [{ name: COPIED }] },
      ]}
      details={{
        label: "details",
        open: false,
        max: 1,
        more: () => ({ text: "and 1 other", name: "and 1 other, details" }),
        lines: [],
      }}
    />,
  );
  return `<!doctype html><html lang="en"${attrs}><head><meta charset="utf-8">
<style>${await fontsCss()}</style><style>${await entryCss("mail")}</style><style>html,body{margin:0}</style></head>
<body><div class="oh-root"><div style="width:${width - CARD_SIDES}px">${head}</div></div></body></html>`;
};

interface Reading {
  /** The lines the sender's printed characters stand on, the name's and the address's each. */
  senderLines: number[];
  /** How often the sender's line says the address. */
  said: number;
  /** The name's box against one line of its own type. */
  nameHeight: number;
  nameLine: number;
  /** Characters of the address a person can read without a cut, at best over the sender's runs. */
  addressShown: number;
  domainWhole: boolean;
  /** The menu and the time: drawn, inside the head, clear of the sender's text and of each other. */
  toolsInside: boolean;
  toolsClear: boolean;
  /** The menu's middle against the name's (beside the sender's two lines where they stand as a block), and the time's. */
  menuOff: number;
  stampOff: number;
  /** The recipients: the lines their characters stand on, and whether the fold's word is whole and inside. */
  toLines: number;
  toInside: boolean;
  toApart: boolean;
  moreWhole: boolean;
}

/** Runs in the page. */
const read = (address: string): Reading => {
  const head = document.querySelector(".oh-messagehead") as HTMLElement;
  const box = head.getBoundingClientRect();
  const shown = (el: Element): boolean => {
    for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
      const c = getComputedStyle(e);
      if (c.display === "none" || c.visibility !== "visible") return false;
    }
    return true;
  };
  /** The box a character is painted inside: every clipping ancestor's. */
  const clip = (el: Element) => {
    let left = -Infinity;
    let right = Infinity;
    for (let a: Element | null = el; a && a !== document.documentElement; a = a.parentElement) {
      if (getComputedStyle(a).overflowX !== "visible") {
        const r = a.getBoundingClientRect();
        left = Math.max(left, r.left);
        right = Math.min(right, r.right);
      }
    }
    return { left, right };
  };
  /** Every character under `host` that is drawn: its text, its line and whether it is painted whole. */
  const characters = (host: Element) => {
    const out: { ch: string; top: number; left: number; right: number; whole: boolean }[] = [];
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      if (!n.parentElement || !shown(n.parentElement)) continue;
      const k = clip(n.parentElement);
      for (let i = 0; i < n.data.length; i++) {
        const range = document.createRange();
        range.setStart(n, i);
        range.setEnd(n, i + 1);
        const r = range.getBoundingClientRect();
        if (r.width <= 0) continue;
        out.push({
          ch: n.data[i]!,
          top: Math.round(r.top),
          left: r.left,
          right: r.right,
          whole: r.left >= k.left - 0.5 && r.right <= k.right + 0.5,
        });
      }
    }
    return out;
  };
  const lines = (host: Element): number => new Set(characters(host).map((c) => c.top)).size;
  /* Off the phone, a finger's two lines stand as one block beside the menu. */
  const phone = document.documentElement.dataset.device === "phone";
  const who = head.querySelector(".oh-messagehead-who") as HTMLElement;
  const runs = [...who.children].filter((el) => shown(el));
  const domain = address.slice(address.lastIndexOf("@"));
  let addressShown = 0;
  let domainWhole = false;
  for (const run of runs) {
    const drawn = characters(run)
      .filter((c) => c.whole)
      .map((c) => c.ch)
      .join("");
    addressShown = Math.max(addressShown, drawn.length);
    if (drawn.endsWith(domain)) domainWhole = true;
  }
  /* The name's line: the first thing the sender draws (under a finger, the local part alone). */
  const first = runs[0] as HTMLElement;
  const nameStyle = getComputedStyle(first);
  const nameBox = first.getBoundingClientRect();
  const nameText = characters(first).filter((c) => c.whole);
  const text = {
    left: nameText.length ? Math.min(...nameText.map((c) => c.left)) : nameBox.left,
    right: nameText.length ? Math.max(...nameText.map((c) => c.right)) : nameBox.right,
    top: nameBox.top,
    bottom: nameBox.bottom,
  };
  const menu = (head.querySelector(".oh-messagehead-tools > .oh-button") as HTMLElement).getBoundingClientRect();
  const stamp = (head.querySelector(".oh-messagehead-stamp") as HTMLElement).getBoundingClientRect();
  /* The unfolded phone hangs the menu's box a step past the head's edge, so that its dots end the line. */
  const inside = (r: DOMRect) => r.width > 0 && r.height > 0 && r.left >= box.left - 0.5 && r.right <= box.right + 8.5;
  const apart = (
    a: { left: number; right: number; top: number; bottom: number },
    b: { left: number; right: number; top: number; bottom: number },
  ) => a.right <= b.left + 0.5 || b.right <= a.left + 0.5 || a.bottom <= b.top + 0.5 || b.bottom <= a.top + 0.5;
  const middle = (r: { top: number; bottom: number }) => (r.top + r.bottom) / 2;
  const outside = (y: number, r: { top: number; bottom: number }) => Math.max(0, r.top - y, y - r.bottom);
  const to = head.querySelector(".oh-messagehead-to") as HTMLElement;
  const toBox = to.getBoundingClientRect();
  const more = to.querySelector("[data-details]") as HTMLElement;
  const moreBox = more.getBoundingClientRect();
  return {
    senderLines: runs.filter((run) => run.textContent !== "").map((run) => lines(run)),
    said: (who.textContent ?? "").split(address).length - 1,
    nameHeight: nameBox.height,
    nameLine: parseFloat(nameStyle.lineHeight),
    addressShown,
    domainWhole,
    toolsInside: inside(menu) && inside(stamp),
    toolsClear: apart(text, menu) && apart(text, stamp) && apart(menu, stamp),
    menuOff: runs.length > 1 && !phone ? outside(middle(menu), who.getBoundingClientRect()) : Math.abs(middle(menu) - middle(text)),
    stampOff: Math.abs(middle(stamp) - middle(text)),
    toLines: lines(to),
    toApart: characters(to)
      .filter((c) => c.whole)
      .sort((a, b) => a.left - b.left)
      .every((c, i, all) => i === 0 || c.left >= all[i - 1]!.right - 1),
    toInside: characters(to).every((c) => !c.whole || (c.left >= toBox.left - 0.5 && c.right <= toBox.right + 0.5)),
    moreWhole:
      moreBox.width > 0 &&
      moreBox.left >= toBox.left - 0.5 &&
      moreBox.right <= toBox.right + 0.5 &&
      characters(more).every((c) => c.whole),
  };
};

async function measure(width: number, device: Device, address: string, touch?: boolean): Promise<Reading> {
  const tab = await browser!.newPage({ viewport: { width, height: 800 } });
  try {
    await tab.setContent(await page(width, device, address, touch));
    await tab.evaluate(() => document.fonts.ready);
    return await tab.evaluate(read, address);
  } finally {
    await tab.close();
  }
}

describe("the open message's head with a sender printed by the address alone", () => {
  it("keeps the sender beside the menu and time in a narrow browser with pointer input", async () => {
    const r = await measure(390, "phone", SENDER, false);
    expect(r.menuOff).toBeLessThanOrEqual(2);
    expect(r.stampOff).toBeLessThanOrEqual(2);
    expect(r.addressShown).toBeGreaterThan(0);
    expect(r.toolsInside && r.toolsClear).toBe(true);
    expect(r.senderLines).toEqual([1]);
  });

  for (const { window, device } of CASES) {
    for (const [what, address] of [
      ["an ordinary address", SENDER],
      ["a long address", LONG_SENDER],
    ] as const) {
      it(`${window}px ${device}, ${what}: the sender, the menu, the time and the recipients keep one line each`, async () => {
        const r = await measure(window, device, address);
        const where = `${window}px ${device}`;
        expect(r.senderLines.length, `${where}: no sender drawn`).toBeGreaterThan(0);
        expect(r.said, `${where}: the address is said more than once`).toBe(1);
        for (const count of r.senderLines) expect(count, `${where}: the sender's address breaks its line`).toBe(1);
        expect(r.nameHeight, `${where}: the sender's line is taller than one line`).toBeLessThanOrEqual(
          r.nameLine + 0.5,
        );
        expect(r.toolsInside, `${where}: the menu or the time is not on screen`).toBe(true);
        expect(r.toolsClear, `${where}: the sender, the menu and the time overlap`).toBe(true);
        expect(r.menuOff, `${where}: the menu is off the sender's line`).toBeLessThanOrEqual(2);
        /* Upright, the unfolded phone ends the recipients' line with the time. */
        if (device !== "fold") {
          expect(r.stampOff, `${where}: the time is off the sender's line`).toBeLessThanOrEqual(2);
        }
        expect(r.toLines, `${where}: the recipients wrap`).toBe(1);
        expect(r.toInside, `${where}: a recipient runs out of the line`).toBe(true);
        expect(r.toApart, `${where}: the recipients are drawn over each other`).toBe(true);
        expect(r.moreWhole, `${where}: the word that opens the details is cut`).toBe(true);
      }, 60_000);
    }

    it(`${window}px ${device}: an ordinary address is on screen whole`, async () => {
      const r = await measure(window, device, SENDER);
      expect(r.addressShown, `${window}px ${device}: the address is cut`).toBe(SENDER.length);
    }, 60_000);

    it(`${window}px ${device}: a long address keeps its domain whole`, async () => {
      const r = await measure(window, device, LONG_SENDER);
      expect(r.domainWhole, `${window}px ${device}: the domain is cut`).toBe(true);
    }, 60_000);
  }

  it("an address the line cannot hold, even alone, is cut once and stays on its line", async () => {
    const r = await measure(420, "desktop", LONG_SENDER);
    for (const count of r.senderLines) expect(count, "the sender's address breaks its line").toBe(1);
    expect(r.nameHeight).toBeLessThanOrEqual(r.nameLine + 0.5);
    expect(r.toolsInside && r.toolsClear, "the menu and the time give way").toBe(true);
  }, 60_000);
});

for (const engine of [chromium, webkit]) {
  it.each([
    [344, "fold"],
    [390, "phone"],
  ] as const)(
    `keeps News date taps separate from Details in ${engine.name()} at %i px`,
    async (width, device) => {
      const browser = await engine.launch();
      try {
        const page = await browser.newPage({ hasTouch: true, viewport: { width, height: 882 } });
        for (const delivery of [false, true]) {
          const card = renderToStaticMarkup(
            <div data-stream-phone-list="">
              <div data-stream-window="">
                <div
                  data-stream-item=""
                  style={{ container: "stream-card / inline-size", width: width - 66 }}
                >
                  <MessageHead
                    preview
                    sender={{ name: "Ari", address: ["ari", "example.invalid"].join("@") }}
                    menu={{ label: "Message" }}
                    delivery={delivery && <span>Delivered to Studio</span>}
                    stamp={{ when: "10:10", full: false, title: "Today", onPress: () => {} }}
                    to={[
                      {
                        word: "to",
                        people: [
                          {
                            name:
                              width === 344
                                ? "My subscription mailboxes"
                                : "My weekly subscription mailboxes",
                            own: true,
                          },
                        ],
                      },
                    ]}
                    details={{
                      label: "Details",
                      name: "Details",
                      open: false,
                      max: 1,
                      lines: [],
                      onToggle: () => {},
                    }}
                  />
                </div>
              </div>
            </div>,
          );
          await page.setContent(`<!doctype html><html data-device="${device}" data-touch="1" data-face="paper" data-scheme="light">
            <style>${await fontsCss()}</style><style>${await entryCss("mail")}</style>
            <body class="oh-root">${card}</body></html>`);
          await page.evaluate(async () => {
            await document.fonts.ready;
            document.addEventListener("click", (event) => {
              (event.target as Element).closest("button")?.setAttribute("data-tapped", "");
            });
          });
          for (const selector of [".oh-messagehead-stamp", "[data-details]"]) {
            const button = page.locator(selector);
            const box = (await button.boundingBox())!;
            if (selector === ".oh-messagehead-stamp") expect.soft(box.height).toBeGreaterThanOrEqual(44);
            for (const offset of [box.height / 2, 1, box.height - 1]) {
              await page.touchscreen.tap(box.x + box.width / 2, box.y + offset);
              expect(await button.evaluate((node) => node.hasAttribute("data-tapped")), selector).toBe(true);
              await button.evaluate((node) => node.removeAttribute("data-tapped"));
            }
          }
        }
      } finally {
        await browser.close();
      }
    },
    30000,
  );
}
