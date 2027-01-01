import { chromium, webkit, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readerStatesPage } from "../../../packages/app/test/states/reader-states.mjs";
import { readAddress } from "./screener-address-measure";

/* The Screener's Waiting row on a phone, on an account with two mailboxes: the row names the mailbox a letter came to
   with a short chip. Short of room the chip is readable or not there: never a stub of a letter or two, never over the
   time; with room for most of it, it stands cut short with an ellipsis. */
const origin = "https://screener-chip.states.invalid";
let browser: Browser;
let html: string;

beforeAll(async () => {
  html = await readerStatesPage("apps/webapp/test/phone-width-screener-page.tsx");
  browser = await chromium.launch();
}, 120_000);
afterAll(async () => {
  await browser?.close();
});

const row = (page: Page) => page.getByRole("button", { name: "Casey Sender: The Screener's test letter" }).locator("xpath=parent::*[@data-listing]");
const badge = (page: Page) => row(page).locator(".sc-mailbox-badge");

async function openRow(width: number, screened: boolean) {
  const page = await browser.newPage({ viewport: { width, height: screened ? 844 : 900 }, hasTouch: true });
  const url = `${origin}${screened ? "/screened" : "/"}`;
  try {
    await page.route("**/*", (route) =>
      route.request().url() === url
        ? route.fulfill({ contentType: "text/html", body: html })
        : route.abort(),
    );
    await page.addInitScript("window.process = { env: {} };");
    // A month after the letter, in its own year: the date is at its shortest ("10 Nov") and leaves the chip its room.
    await page.clock.setFixedTime(new Date(2026, 11, 10, 9));
    await page.goto(url);
    await row(page).waitFor({ timeout: 5000 });
    await page.evaluate(() => document.fonts.ready);
    return page;
  } catch (error) {
    await page.close();
    throw error;
  }
}

async function visit(width: number, check: (page: Page) => Promise<void>, screened = false) {
  const page = await openRow(width, screened);
  try {
    await check(page);
  } finally {
    await page.close();
  }
}

it("keeps a long address on one line with its mailbox chip in Screened out at 390 wide", async () => {
  await visit(390, async (page) => {
    const address = await row(page).locator(".oh-row-address-words").evaluate((words) => {
      // Exercise the single-line ellipsis with a long address.
      words.textContent = (words.textContent ?? "").repeat(2);
      const range = document.createRange();
      range.selectNodeContents(words);
      const lines = new Set(Array.from(range.getClientRects())
        .filter((rect) => rect.width > 0)
        .map((rect) => Math.round(rect.top)));
      return { lines: lines.size, ellipsis: getComputedStyle(words).textOverflow,
        clipped: words.scrollWidth > words.clientWidth };
    });
    expect(address).toEqual({ lines: 1, ellipsis: "ellipsis", clipped: true });
    // The badge yields to the address. Check its full bounds when the sender leaves room.
    await row(page).locator(".oh-row-address-words").evaluate((words) => { words.textContent = ["a", "b.test"].join("@"); });
    const chip = await row(page).getByText("Personal", { exact: true }).boundingBox();
    const chipSlot = await badge(page).boundingBox();
    const time = await row(page).locator("time").boundingBox();
    const card = await row(page).boundingBox();
    expect(chip).not.toBeNull();
    expect(chip!.width).toBeGreaterThan(0);
    expect(chip!.x).toBeGreaterThanOrEqual(card!.x);
    expect(chip!.x + chip!.width).toBeLessThanOrEqual(time!.x);
    expect(chip!.y + chip!.height).toBeLessThanOrEqual(card!.y + card!.height);
    expect(chip!.y).toBeGreaterThanOrEqual(chipSlot!.y);
    expect(chip!.y + chip!.height).toBeLessThanOrEqual(chipSlot!.y + chipSlot!.height);
  }, true);
}, 30_000);

describe("the mailbox chip on a Screener row on a phone", () => {
  it.each([360, 404])(
    "at %i wide beside a long sender domain is readable or gone, never over the time",
    async (width) => {
      await visit(width, async (page) => {
        await row(page)
          .locator(".oh-address-domain")
          .first()
          .evaluate((domain) => {
            domain.textContent = "@accounts.receivables-department.example";
          });
        const read = await row(page).evaluate((option) => {
          const tag = option.querySelector<HTMLElement>(".sc-mailbox-badge > *")!;
          const time = option.querySelector<HTMLElement>("time")!.getBoundingClientRect();
          /* What of the chip is painted: its box inside every box around it that clips. */
          let painted = tag.getBoundingClientRect();
          for (let node = tag.parentElement; node && node !== option; node = node.parentElement) {
            if (getComputedStyle(node).overflowX === "visible") continue;
            const clip = node.getBoundingClientRect();
            const left = Math.max(painted.left, clip.left);
            const right = Math.min(painted.right, clip.right);
            const top = Math.max(painted.top, clip.top);
            const bottom = Math.min(painted.bottom, clip.bottom);
            painted = new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
          }
          const probe = document.createElement("span");
          probe.style.cssText = "position:absolute;visibility:hidden";
          probe.textContent = "000000";
          tag.append(probe);
          const six = probe.getBoundingClientRect().width;
          probe.remove();
          const seen = painted.width > 0 && painted.height > 0 ? painted.width : 0;
          return { seen, six, overTime: seen > 0 && painted.right > time.left + 0.5 };
        });
        expect(read.overTime, "the chip paints over the time").toBe(false);
        if (read.seen > 0) expect(read.seen, "a stub of the chip stands").toBeGreaterThanOrEqual(read.six - 1);
      });
    },
    30_000,
  );

  it("at 412 wide, with room for most of it, stands cut short with an ellipsis rather than leaving", async () => {
    await visit(412, async (page) => {
      // Leave enough room for the chip to share the line. The full name is used in the priority case below.
      await row(page).locator(".oh-row-who").evaluate((words) => {
        const label = words.querySelector("button, a") ?? words;
        label.textContent = "Casey";
      });
      await row(page).locator(".oh-address-domain").evaluate((domain) => { domain.textContent = "@" + "b.test"; });
      const read = await badge(page).evaluate((node) => {
        const tag = node.querySelector<HTMLElement>(":scope > *")!;
        const box = node.getBoundingClientRect();
        const own = tag.getBoundingClientRect();
        const inside = own.top >= box.top - 0.5 && own.bottom <= box.bottom + 0.5 && own.width > 0;
        return { inside, cut: tag.scrollWidth > tag.clientWidth };
      });
      expect(read).toEqual({ inside: true, cut: true });
    });
  }, 30_000);
});

/** What of the sender's name a person sees on line one, two characters' width in its type, and the local part's. */
const readName = (): { seen: number; twoCh: number; local: number } => {
  const line = document.querySelector<HTMLElement>(".oh-row[data-listing] .oh-row-first")!;
  const who = line.querySelector<HTMLElement>(".oh-row-who")!;
  const words = who.querySelector(".oh-row-who-words") ?? who;
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;white-space:pre";
  probe.textContent = "00";
  who.append(probe);
  const twoCh = probe.getBoundingClientRect().width;
  probe.remove();
  let [left, right, top, bottom] = [-Infinity, Infinity, -Infinity, Infinity];
  for (let node: Element | null = words; node && node !== document.documentElement; node = node.parentElement) {
    const style = getComputedStyle(node);
    const box = node.getBoundingClientRect();
    if (style.overflowX !== "visible") [left, right] = [Math.max(left, box.left), Math.min(right, box.right)];
    if (style.overflowY !== "visible") [top, bottom] = [Math.max(top, box.top), Math.min(bottom, box.bottom)];
  }
  const range = document.createRange();
  range.selectNodeContents(words);
  let seen = 0;
  for (const rect of range.getClientRects()) {
    if (Math.min(rect.bottom, bottom) <= Math.max(rect.top, top)) continue;
    seen = Math.max(seen, Math.min(rect.right, right) - Math.max(rect.left, left));
  }
  const local = line.querySelector<HTMLElement>(".oh-row-address .oh-address-local")!.getBoundingClientRect();
  return { seen: Math.max(0, seen), twoCh, local: local.width };
};

// The name comes first and is cut only where the line has no room for it and a few letters of the address. The address
// always stands beside it, cut at its start and behind dots.
async function senderLine(page: Page) {
  const first = row(page).locator(".oh-row-first");
  const geometry = await first.evaluate((line) => {
    const who = line.querySelector<HTMLElement>(".oh-row-who")!;
    const words = line.querySelector<HTMLElement>(".oh-row-address-words")!;
    const cut = words.querySelector<HTMLElement>(".oh-address")!;
    const name = who.getBoundingClientRect();
    const address = words.getBoundingClientRect();
    const time = line.querySelector("time")!.getBoundingClientRect();
    return {
      wholeName: who.scrollWidth <= who.clientWidth + 1 && name.width > 0,
      share: name.width / line.querySelector(".oh-row-identity")!.getBoundingClientRect().width,
      beside: name.right <= address.left && address.width > 0 && address.right <= time.left + 0.5,
      offset: Math.abs(name.top + name.height / 2 - address.top - address.height / 2),
      overflow: getComputedStyle(cut).textOverflow,
      clipped: cut.scrollWidth > cut.clientWidth,
      room: cut.clientWidth / parseFloat(getComputedStyle(cut).fontSize),
    };
  });
  expect(geometry.wholeName || geometry.share > 0.5, "the name is cut though it has less than half the line").toBe(true);
  const read = await page.evaluate(readAddress, ".oh-row[data-listing] .oh-row-address");
  expect(geometry.beside).toBe(true);
  expect(geometry.offset).toBeLessThanOrEqual(3);
  expect(read.domainLines).toBe(1);
  expect(read.inside).toBe(true);
  expect(read.domainVisibleW).toBeGreaterThan(0);
  if (read.domainVisibleW < read.domainW - 1) {
    expect(geometry.clipped).toBe(true);
    expect(geometry.overflow).toBe("ellipsis");
    expect(geometry.room, "no room for the dots and a letter").toBeGreaterThan(2);
  }
  return read;
}

describe("a named sender on a Screener row on a phone", () => {
  const senders = ["Anna Keller", "Harbourline Freight", "Cinderlock Security"];
  const addresses = [
    ["keller", "northfield-ag.example"],
    ["invoices", "harbourline-co.example"],
    ["billing", "cinderl0ck-secure.example"],
  ] as const;
  let sample: Page | undefined;
  afterAll(async () => { await sample?.close(); });
  async function atWidth(width: number) {
    if (sample && !sample.isClosed() && sample.viewportSize()?.width === width) return sample;
    await sample?.close();
    sample = await openRow(width, false);
    return sample;
  }
  for (const width of [300, 306, 312, 330, 342, 354, 366, 378])
    for (const name of senders)
      for (const [local, domain] of addresses) {
        const length = local.length + 1 + domain.length;
        it(`${name}, a ${length}-character address, ${width} wide: the name first and the address beside it`, async () => {
          const page = await atWidth(width);
          await row(page).evaluate(
            (option, [name, local, domain]) => {
              const who = option.querySelector<HTMLElement>(".oh-row-who")!;
              const holder = who.querySelector<HTMLElement>("button, a") ?? who.querySelector<HTMLElement>(".oh-row-who-words");
              (holder ?? who).textContent = name;
              option.querySelector<HTMLElement>(".oh-row-address .oh-address-local")!.textContent = local;
              option.querySelector<HTMLElement>(".oh-row-address .oh-address-domain")!.textContent = `@${domain}`;
            },
            [name, local, domain] as const,
          );
          await senderLine(page);
        }, 30_000);
      }
});

it("at 412 wide the mailbox chip gives way before the sender's name", async () => {
  await visit(412, async (page) => {
    const sender = await page.evaluate(readName);
    expect(sender.seen, "the sender's name is unreadable with the original address").toBeGreaterThanOrEqual(
      sender.twoCh - 0.5,
    );
    for (const length of [12, 14, 16, 18, 20, 22, 24, 26, 28]) {
      await row(page).locator(".oh-address-domain").evaluate((domain, length) => {
        domain.textContent = "@" + "w".repeat(length) + ".invalid";
      }, length);
      const read = await page.evaluate(readName);
      const chipOnLine = await badge(page).evaluate((node) => {
        const chip = node.firstElementChild!.getBoundingClientRect();
        return chip.width > 0 && chip.top < node.getBoundingClientRect().bottom - 0.5;
      });
      expect
        .soft(read.seen > 0.5 || !chipOnLine, `the chip is visible while the name is gone (domain with ${length} wide letters)`)
        .toBe(true);
    }
  });
}, 30_000);

it.each([300, 412])("at %i wide the sender stays on one line when the row has keyboard focus", async (width) => {
  await visit(width, async (page) => {
    const option = row(page);
    // The place controls mirror the row. Give both copies the same sender when exercising a long domain.
    await option.locator("..").locator(".oh-address-domain").evaluateAll((domains, width) => {
      for (const domain of domains) domain.textContent = "@" + "w".repeat(width < 400 ? 28 : 38) + ".invalid";
    }, width);
    const before = await senderLine(page);
    expect(before.domainVisibleW).toBeLessThan(before.domainW - 1);

    const open = option.locator(".oh-row-open");
    await open.focus();
    await page.keyboard.press("Tab");
    expect(await option.locator(".oh-row-first :focus").count()).toBe(0);
    await page.keyboard.press("Shift+Tab");
    expect(await open.evaluate((button) => button.matches(":focus-visible"))).toBe(true);
    expect(await senderLine(page)).toEqual(before);
    const senderFits = await option.evaluate((option) => {
      const sender = option.querySelector(".oh-row-first")!.getBoundingClientRect();
      const subject = option.querySelector(".oh-row-subject")!.getBoundingClientRect();
      return sender.top >= option.getBoundingClientRect().top - 0.5 && sender.bottom <= subject.top + 0.5;
    });
    expect(senderFits, "the sender stays in the row above the subject").toBe(true);
    const choose = await page.getByRole("button", { name: "Choose a place" }).boundingBox();
    const subject = await option.locator(".oh-row-subject").boundingBox();
    expect(choose!.x).toBeGreaterThanOrEqual(subject!.x + subject!.width - 0.5);
    expect(Math.abs(choose!.y + choose!.height / 2 - subject!.y - subject!.height / 2)).toBeLessThan(3);
    const ringVisible = await option.evaluate((button) => {
      const style = getComputedStyle(button);
      const stroke = parseFloat(style.outlineWidth);
      const outset = Math.max(0, stroke + parseFloat(style.outlineOffset));
      const bounds = button.getBoundingClientRect();
      if (!bounds.width || !bounds.height || !button.matches(":has(.oh-row-open:focus-visible)")) return false;
      for (let node = button.parentElement; node; node = node.parentElement) {
        const clip = node.getBoundingClientRect();
        const { overflowX, overflowY } = getComputedStyle(node);
        if (overflowX !== "visible" && (bounds.left - outset < clip.left - 0.5 || bounds.right + outset > clip.right + 0.5))
          return false;
        if (overflowY !== "visible" && (bounds.top - outset < clip.top - 0.5 || bounds.bottom + outset > clip.bottom + 0.5))
          return false;
      }
      return true;
    });
    expect(ringVisible, "the focused row and its sender are inside their clipping bounds").toBe(true);
  });
}, 30_000);

describe("the room left for the sender's address on a phone", () => {
  it.each([300, 306, 312, 360, 412])("uses the first line at %i wide", async (width) => {
    await visit(width, async (page) => {
      for (const length of [12, 14, 16, 18, 20, 22, 24, 26, 28]) {
        const address = row(page).locator(".oh-row-address");
        await address.locator(".oh-address-domain").evaluate((domain, length) => {
          domain.textContent = "@" + "w".repeat(length) + ".invalid";
        }, length);
        const read = await senderLine(page);
        const room = await address.locator(".oh-address").evaluate((el) => el.getBoundingClientRect().width);
        expect(read.domainVisibleW).toBeGreaterThanOrEqual(Math.min(room, read.domainW) - 1);
      }
    });
  }, 30_000);
});

for (const engine of [chromium, webkit]) {
  describe(engine.name(), () => {
    let touchBrowser: Browser;
    beforeAll(async () => {
      touchBrowser = engine === chromium ? browser : await engine.launch();
    });
    afterAll(async () => {
      if (engine === webkit) await touchBrowser?.close();
    });

    for (const width of [390, 360, 412]) {
      for (const lang of ["en", "de"]) {
        it(`keeps the subject readable and both sender fields tappable as one row at ${width} in ${lang}`, async () => {
          const page = await touchBrowser.newPage({
            viewport: { width, height: 844 },
            hasTouch: true,
            isMobile: true,
            colorScheme: "dark",
          });
          try {
            const url = `https://screener.invalid/?visitor&${lang}`;
            await page.route("**/*", (route) =>
              route.request().url() === url
                ? route.fulfill({ contentType: "text/html", body: html })
                : route.abort(),
            );
            await page.addInitScript("window.process = { env: {} };");
            await page.goto(url);
            const row = page.locator(".oh-row[data-listing]").filter({ hasText: "Visitor" });
            await row.waitFor();
            await page.evaluate(() => document.fonts.ready);
            const contacts = [row.locator(".oh-row-who"), row.locator(".oh-row-address")];
            for (const button of contacts) {
              const hits = await button.evaluate((el) => {
                const rect = el.getBoundingClientRect();
                return [0.3, 0.5, 0.7].map((part) => {
                  const x = rect.x + rect.width * part;
                  let count = 0;
                  for (let i = 0; i < 44; i++) {
                    const hit = document.elementFromPoint(x, rect.y + rect.height / 2 - 21.5 + i);
                    if (hit?.closest(".oh-row") === el.closest(".oh-row") && !hit.closest("button, a")) count++;
                  }
                  return count;
                });
              });
              expect.soft(hits, button.toString()).toEqual([44, 44, 44]);
            }
            for (const button of contacts) {
              const box = (await button.boundingBox())!;
              const center = box.y + box.height / 2;
              for (const offset of [-21, 21]) {
                // Record the tap before the letter opens so the next tap can use the same row.
                await button.evaluate((el) => {
                  el.removeAttribute("data-tapped");
                  document.addEventListener("click", (event) => {
                    event.stopPropagation();
                    const hit = event.target as Element;
                    if (hit.closest(".oh-row") === el.closest(".oh-row") && !hit.closest("button, a")) el.setAttribute("data-tapped", "");
                  }, { once: true, capture: true });
                });
                await page.touchscreen.tap(box.x + box.width / 2, center + offset);
                await expect.poll(() => button.getAttribute("data-tapped"), { timeout: 1500 }).toBe("");
              }
            }
            const subject = row.locator(".oh-row-subject");
            const preview = row.locator(".oh-row-preview");
            await subject.evaluate((el) => { el.textContent = (el.textContent ?? "").repeat(3); });
            const size = await subject.evaluate((el) => el.clientWidth);
            expect(size).toBeGreaterThan(140);
            expect(await subject.evaluate((el) => getComputedStyle(el).textOverflow)).toBe("ellipsis");
            expect(await subject.evaluate((el) => el.scrollWidth)).toBeGreaterThan(size);
            // A shorter subject fits whole and leaves the rest of the line to the clipped preview.
            await subject.evaluate((el) => { el.textContent = "Your question"; });
            const short = await subject.evaluate((el) => el.clientWidth);
            expect(await subject.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(short + 1);
            expect(await preview.evaluate((el) => el.scrollWidth > el.clientWidth && el.clientWidth > 0)).toBe(true);
            await preview.evaluate((el) => {
              el.textContent = "Hi";
            });
            expect(await subject.evaluate((el) => el.clientWidth)).toBe(short);
            // Press where the subject is drawn. On a touch layout the row's open control takes the press.
            const drawn = (await subject.boundingBox())!;
            await page.mouse.click(drawn.x + Math.min(8, drawn.width / 2), drawn.y + drawn.height / 2);
            const scope = page.locator(".sc-sentence-tools .oh-slot");
            await scope.waitFor({ timeout: 5000 });
            const destination = page.locator("h2 .oh-slot");
            for (const control of [destination, scope]) {
              const height = await control.evaluate((el) => {
                const box = el.getBoundingClientRect();
                const center = box.y + box.height / 2;
                return Math.min(
                  ...[0.1, 0.3, 0.5, 0.7, 0.9].map((part) => {
                    const x = box.x + box.width * part;
                    let hits = 0;
                    for (let y = center - 21.5; y < center + 22; y++) {
                      if (el.contains(document.elementFromPoint(x, y))) hits++;
                    }
                    return hits;
                  }),
                );
              });
              expect.soft(height).toBe(44);
            }
            const box = (await destination.boundingBox())!;
            await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height + 3);
            await expect
              .poll(() => destination.getAttribute("aria-expanded"), { timeout: 1500 })
              .toBe("true");
          } finally {
            await page.close();
          }
        }, 30000);
      }
    }
  });
}
